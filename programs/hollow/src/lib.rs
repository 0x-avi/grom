//! Hollow: on-chain money for the staked worm arena.
//!
//! Money flow (all amounts in the mint's base units, e.g. micro-USDC):
//!
//! ```text
//!  L1  join(stake) ──► fee (if any) → treasury token account
//!                 └──► rest     → vault token account  (never delegated)
//!                       Player.balance = 50%, Player.pending_scatter = 50%
//!  L1  delegate_player / delegate_arena ──► Ephemeral Rollup (gasless, ms updates)
//!  ER  settle_join      pending_scatter → Arena.pellet_pool       (map-wide scatter)
//!  ER  apply_delta      Player.balance ↔ Arena.pellet_pool        (eat / boost / spill)
//!  ER  mark_dead        Player.balance → Arena.pellet_pool        (death spill)
//!  ER  start_exit       signed by the player's wallet or session key
//!  ER  complete_exit    ≥ exit_seconds later, still alive → commit + undelegate Player
//!  L1  withdraw         vault → player's token account, Player closed
//!  ER  request_scatter / callback_scatter: MagicBlock VRF seed for fair pellet placement
//! ```
//!
//! Invariant (checked in every balance-moving instruction):
//! `vault == Σ Player.balance + Σ Player.pending_scatter + Arena.pellet_pool` (fees sit apart).
//! The game server is the only signer allowed to move balances on the ER (`Config.server`);
//! it posts a hash of every tick's inputs + state (`post_tick_hash`) so rounds can be replayed.
#![allow(unexpected_cfgs)]
#![allow(deprecated)]

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral, vrf, vrf_callback};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::commit_and_undelegate_accounts;
use ephemeral_vrf_sdk::instructions::{create_request_randomness_ix, RequestRandomnessParams};
use ephemeral_vrf_sdk::types::SerializableAccountMeta;

declare_id!("3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA");

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"vault";
pub const TREASURY_SEED: &[u8] = b"treasury";
pub const ARENA_SEED: &[u8] = b"arena";
pub const PLAYER_SEED: &[u8] = b"player";
/// How long after `start_exit` someone other than the game server may complete a cash-out.
pub const SELF_EXIT_SECONDS: i64 = 24 * 60 * 60;

#[ephemeral]
#[program]
pub mod hollow {
    use super::*;

    // ───────────────────────────── L1: setup ─────────────────────────────

    pub fn init_config(
        ctx: Context<InitConfig>,
        server: Pubkey,
        fee_bps: u16,
        worm_share_bps: u16,
        exit_seconds: u32,
        min_stake: u64,
    ) -> Result<()> {
        require!(fee_bps <= 1_000, HollowError::BadParams); // max 10%
        require!(worm_share_bps <= 10_000, HollowError::BadParams);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.server = server;
        c.mint = ctx.accounts.mint.key();
        c.fee_bps = fee_bps;
        c.worm_share_bps = worm_share_bps;
        c.exit_seconds = exit_seconds;
        c.min_stake = min_stake;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    /// Change the game server's key. Admin only, so the server never needs the admin key.
    pub fn set_server(ctx: Context<AdminConfig>, server: Pubkey) -> Result<()> {
        ctx.accounts.config.server = server;
        Ok(())
    }

    /// Change the entry fee (basis points, max 10%). Admin only; rounds already staked aren't affected.
    pub fn set_fee(ctx: Context<AdminConfig>, fee_bps: u16) -> Result<()> {
        require!(fee_bps <= 1_000, HollowError::BadParams);
        ctx.accounts.config.fee_bps = fee_bps;
        Ok(())
    }

    pub fn init_arena(ctx: Context<InitArena>) -> Result<()> {
        let a = &mut ctx.accounts.arena;
        a.pellet_pool = 0;
        a.players = 0;
        a.seed = [0; 32];
        a.tick_hash = [0; 32];
        a.tick = 0;
        a.bump = ctx.bumps.arena;
        Ok(())
    }

    // ───────────────────────────── L1: join ─────────────────────────────

    /// Deposit `stake`: the fee, if one is set, goes to the treasury; the rest to the vault.
    /// Half the rest becomes your worm (`balance`), half is scattered across the map (`pending_scatter`).
    /// `session_key` is a throwaway key the browser holds so gameplay calls need no wallet popups.
    pub fn join(ctx: Context<Join>, stake: u64, session_key: Pubkey) -> Result<()> {
        let c = &ctx.accounts.config;
        require!(stake >= c.min_stake, HollowError::StakeTooSmall);
        let p = &ctx.accounts.player;
        // (A dead player's account is back on L1 too: they can stake again.)
        require!(
            p.status == Status::None as u8 || p.status == Status::Done as u8 || p.status == Status::Dead as u8,
            HollowError::AlreadyPlaying
        );

        let (fee, worm, scatter) = split_stake(stake, c.fee_bps, c.worm_share_bps);
        let decimals = ctx.accounts.mint.decimals;
        let tp = ctx.accounts.token_program.key();
        let from = ctx.accounts.user_token.to_account_info();
        let mint = ctx.accounts.mint.to_account_info();
        let auth = ctx.accounts.wallet.to_account_info();
        if fee > 0 {
            pay_from_user(tp, from.clone(), mint.clone(), ctx.accounts.treasury.to_account_info(), auth.clone(), fee, decimals)?;
        }
        pay_from_user(tp, from, mint, ctx.accounts.vault.to_account_info(), auth, worm + scatter, decimals)?;

        let p = &mut ctx.accounts.player;
        p.wallet = ctx.accounts.wallet.key();
        p.session_key = session_key;
        p.balance = worm;
        p.pending_scatter = scatter;
        p.staked = stake;
        p.status = Status::Alive as u8;
        p.exit_started_at = 0;
        p.bump = ctx.bumps.player;
        emit!(Joined { wallet: p.wallet, stake, worm, scatter, fee });
        Ok(())
    }

    /// Hand the Player account to the Ephemeral Rollup for the round.
    /// The first remaining account, if given, picks the rollup validator (region).
    pub fn delegate_player(ctx: Context<DelegatePlayer>) -> Result<()> {
        let wallet = ctx.accounts.wallet.key();
        ctx.accounts.delegate_player(
            &ctx.accounts.wallet,
            &[PLAYER_SEED, wallet.as_ref()],
            DelegateConfig { commit_frequency_ms: 30_000, validator: ctx.remaining_accounts.first().map(|a| a.key()) },
        )?;
        Ok(())
    }

    /// Hand the shared Arena (pellet pool) to the Ephemeral Rollup. Admin, once.
    pub fn delegate_arena(ctx: Context<DelegateArena>) -> Result<()> {
        ctx.accounts.delegate_arena(
            &ctx.accounts.admin,
            &[ARENA_SEED],
            DelegateConfig { commit_frequency_ms: 30_000, validator: ctx.remaining_accounts.first().map(|a| a.key()) },
        )?;
        Ok(())
    }

    // ───────────────────── ER: live balances (server-signed) ─────────────────────

    /// Move a new player's scatter share into the map-wide pellet pool.
    pub fn settle_join(ctx: Context<ServerPlayerArena>) -> Result<()> {
        let p = &mut ctx.accounts.player;
        let a = &mut ctx.accounts.arena;
        a.pellet_pool = a.pellet_pool.checked_add(p.pending_scatter).ok_or(HollowError::Overflow)?;
        p.pending_scatter = 0;
        a.players = a.players.saturating_add(1);
        Ok(())
    }

    /// Net balance change for one player since the last call: positive = ate pellets,
    /// negative = boost burn. Money only moves between the player and the pool.
    pub fn apply_delta(ctx: Context<ServerPlayerArena>, delta: i64) -> Result<()> {
        let p = &mut ctx.accounts.player;
        require!(p.status == Status::Alive as u8 || p.status == Status::Exiting as u8, HollowError::NotAlive);
        let a = &mut ctx.accounts.arena;
        let before = p.balance as u128 + a.pellet_pool as u128;
        if delta >= 0 {
            let d = delta as u64;
            a.pellet_pool = a.pellet_pool.checked_sub(d).ok_or(HollowError::PoolEmpty)?;
            p.balance = p.balance.checked_add(d).ok_or(HollowError::Overflow)?;
        } else {
            let d = delta.unsigned_abs();
            p.balance = p.balance.checked_sub(d).ok_or(HollowError::Insufficient)?;
            a.pellet_pool = a.pellet_pool.checked_add(d).ok_or(HollowError::Overflow)?;
        }
        require!(p.balance as u128 + a.pellet_pool as u128 == before, HollowError::Invariant);
        Ok(())
    }

    /// Head hit a body: everything the player held spills into the pool around the corpse,
    /// and their (now empty) account goes back to L1 so they can play again.
    pub fn mark_dead(ctx: Context<MarkDead>, killer: Pubkey) -> Result<()> {
        let p = &mut ctx.accounts.player;
        require!(p.status == Status::Alive as u8 || p.status == Status::Exiting as u8, HollowError::NotAlive);
        let a = &mut ctx.accounts.arena;
        let spilled = p.balance + p.pending_scatter;
        a.pellet_pool = a.pellet_pool.checked_add(spilled).ok_or(HollowError::Overflow)?;
        p.balance = 0;
        p.pending_scatter = 0;
        p.status = Status::Dead as u8;
        a.players = a.players.saturating_sub(1);
        emit!(Died { wallet: p.wallet, killer, spilled });
        p.exit(&crate::ID)?;
        commit_and_undelegate_accounts(
            &ctx.accounts.server,
            vec![&ctx.accounts.player.to_account_info()],
            &ctx.accounts.magic_context,
            &ctx.accounts.magic_program,
            None,
        )?;
        Ok(())
    }

    /// Replay/audit trail: hash of the tick's inputs and resulting state.
    pub fn post_tick_hash(ctx: Context<ServerArena>, tick: u64, hash: [u8; 32]) -> Result<()> {
        let a = &mut ctx.accounts.arena;
        require!(tick > a.tick, HollowError::BadParams);
        a.tick = tick;
        a.tick_hash = hash;
        Ok(())
    }

    // ───────────────────────────── ER: cash-out ─────────────────────────────

    /// Press E. Signed by the wallet, its session key, or the game server relaying the key press.
    pub fn start_exit(ctx: Context<StartExit>) -> Result<()> {
        let p = &mut ctx.accounts.player;
        let s = ctx.accounts.signer.key();
        require!(s == p.wallet || s == p.session_key || s == ctx.accounts.config.server, HollowError::Unauthorized);
        require!(p.status == Status::Alive as u8, HollowError::NotAlive);
        p.status = Status::Exiting as u8;
        p.exit_started_at = Clock::get()?.unix_timestamp;
        emit!(ExitStarted { wallet: p.wallet, balance: p.balance });
        Ok(())
    }

    /// Survived the countdown: lock the balance and send the Player account back to L1.
    /// The game server sends this. Anyone else has to wait a day: that way nobody can cash out on-chain
    /// behind the game's back, but players can still get their money out if the server is gone for good.
    pub fn complete_exit(ctx: Context<CompleteExit>) -> Result<()> {
        let by_server = ctx.accounts.payer.key() == ctx.accounts.config.server;
        let wait = if by_server { ctx.accounts.config.exit_seconds as i64 } else { SELF_EXIT_SECONDS };
        let p = &mut ctx.accounts.player;
        require!(p.status == Status::Exiting as u8, HollowError::NotExiting);
        let now = Clock::get()?.unix_timestamp;
        require!(now - p.exit_started_at >= wait, HollowError::TooEarly);
        p.status = Status::Withdrawable as u8;
        p.exit(&crate::ID)?;
        commit_and_undelegate_accounts(
            &ctx.accounts.payer,
            vec![&ctx.accounts.player.to_account_info()],
            &ctx.accounts.magic_context,
            &ctx.accounts.magic_program,
            None,
        )?;
        Ok(())
    }

    /// The round can't go on (the game server restarted): unlock what the player still holds, no countdown.
    /// Works whether or not the scatter share had reached the map yet.
    pub fn void_round(ctx: Context<VoidRound>) -> Result<()> {
        let p = &mut ctx.accounts.player;
        require!(p.status == Status::Alive as u8 || p.status == Status::Exiting as u8, HollowError::NotAlive);
        p.balance = p.balance.checked_add(p.pending_scatter).ok_or(HollowError::Overflow)?;
        p.pending_scatter = 0;
        p.status = Status::Withdrawable as u8;
        p.exit(&crate::ID)?;
        commit_and_undelegate_accounts(
            &ctx.accounts.server,
            vec![&ctx.accounts.player.to_account_info()],
            &ctx.accounts.magic_context,
            &ctx.accounts.magic_program,
            None,
        )?;
        Ok(())
    }

    /// Back on L1: pay the locked balance out of the vault to the player's own token account.
    /// Anyone may send this (the game server does), so cashing out needs no wallet popup.
    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        let p = &ctx.accounts.player;
        require!(p.status == Status::Withdrawable as u8, HollowError::NotWithdrawable);
        let amount = p.balance;
        let bump = ctx.accounts.config.bump;
        let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.user_token.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                seeds,
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;
        let p = &mut ctx.accounts.player;
        p.balance = 0;
        p.status = Status::Done as u8;
        emit!(CashedOut { wallet: p.wallet, amount });
        Ok(())
    }

    /// Admin takes any fees collected.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
        let bump = ctx.accounts.config.bump;
        let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.treasury.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.to.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                seeds,
            ),
            amount,
            ctx.accounts.mint.decimals,
        )
    }

    // ───────────────────────────── VRF: fair scatter ─────────────────────────────

    /// Ask MagicBlock VRF for a seed; the server derives every scattered pellet's position from it,
    /// so anyone can verify the map-wide 50% scatter wasn't steered toward a friend.
    pub fn request_scatter(ctx: Context<RequestScatter>, client_seed: u8) -> Result<()> {
        let ix = create_request_randomness_ix(RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: crate::ID,
            callback_discriminator: instruction::CallbackScatter::DISCRIMINATOR.to_vec(),
            caller_seed: [client_seed; 32],
            accounts_metas: Some(vec![SerializableAccountMeta {
                pubkey: ctx.accounts.arena.key(),
                is_signer: false,
                is_writable: true,
            }]),
            callback_args: None,
        });
        ctx.accounts.invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        Ok(())
    }

    pub fn callback_scatter(ctx: Context<CallbackScatter>, randomness: [u8; 32]) -> Result<()> {
        ctx.accounts.arena.seed = randomness;
        emit!(ScatterSeed { seed: randomness });
        Ok(())
    }
}

fn pay_from_user<'info>(
    token_program: Pubkey,
    from: AccountInfo<'info>,
    mint: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    amount: u64,
    decimals: u8,
) -> Result<()> {
    token_interface::transfer_checked(
        CpiContext::new(token_program, TransferChecked { from, mint, to, authority }),
        amount,
        decimals,
    )
}

/// Same split as the game server (packages/sim `splitStake`): fee first, worm gets the rounded-up half.
pub fn split_stake(stake: u64, fee_bps: u16, worm_share_bps: u16) -> (u64, u64, u64) {
    let fee = stake * fee_bps as u64 / 10_000;
    let net = stake - fee;
    let worm = (net * worm_share_bps as u64).div_ceil(10_000);
    (fee, worm, net - worm)
}

// ───────────────────────────── state ─────────────────────────────

#[repr(u8)]
pub enum Status {
    None = 0,
    Alive = 1,
    Exiting = 2,
    Dead = 3,
    Withdrawable = 4,
    Done = 5,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// The game server's key: the only signer allowed to move balances on the ER.
    pub server: Pubkey,
    pub mint: Pubkey,
    pub fee_bps: u16,
    pub worm_share_bps: u16,
    pub exit_seconds: u32,
    pub min_stake: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Arena {
    /// Money lying on the map as pellets.
    pub pellet_pool: u64,
    pub players: u32,
    /// Latest VRF seed for scatter placement.
    pub seed: [u8; 32],
    pub tick: u64,
    pub tick_hash: [u8; 32],
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Player {
    pub wallet: Pubkey,
    pub session_key: Pubkey,
    pub balance: u64,
    pub pending_scatter: u64,
    pub staked: u64,
    pub status: u8,
    pub exit_started_at: i64,
    pub bump: u8,
}

// ───────────────────────────── accounts ─────────────────────────────

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(init, payer = admin, seeds = [VAULT_SEED], bump, token::mint = mint, token::authority = config, token::token_program = token_program)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    #[account(init, payer = admin, seeds = [TREASURY_SEED], bump, token::mint = mint, token::authority = config, token::token_program = token_program)]
    pub treasury: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitArena<'info> {
    #[account(mut, address = config.admin)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(init, payer = admin, space = 8 + Arena::INIT_SPACE, seeds = [ARENA_SEED], bump)]
    pub arena: Account<'info, Arena>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Join<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = wallet, space = 8 + Player::INIT_SPACE, seeds = [PLAYER_SEED, wallet.key().as_ref()], bump)]
    pub player: Account<'info, Player>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = wallet)]
    pub user_token: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [TREASURY_SEED], bump)]
    pub treasury: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegatePlayer<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,
    /// CHECK: the player PDA for this wallet; ownership moves to the delegation program.
    #[account(mut, del, seeds = [PLAYER_SEED, wallet.key().as_ref()], bump)]
    pub player: AccountInfo<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateArena<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    /// CHECK: the arena PDA; ownership moves to the delegation program.
    #[account(mut, del, seeds = [ARENA_SEED], bump)]
    pub arena: AccountInfo<'info>,
}

#[derive(Accounts)]
pub struct ServerPlayerArena<'info> {
    #[account(address = config.server @ HollowError::Unauthorized)]
    pub server: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [PLAYER_SEED, player.wallet.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
    #[account(mut, seeds = [ARENA_SEED], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
}

#[commit]
#[derive(Accounts)]
pub struct MarkDead<'info> {
    #[account(mut, address = config.server @ HollowError::Unauthorized)]
    pub server: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [PLAYER_SEED, player.wallet.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
    #[account(mut, seeds = [ARENA_SEED], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
}

#[commit]
#[derive(Accounts)]
pub struct VoidRound<'info> {
    #[account(mut, address = config.server @ HollowError::Unauthorized)]
    pub server: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [PLAYER_SEED, player.wallet.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    #[account(address = config.admin @ HollowError::Unauthorized)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct ServerArena<'info> {
    #[account(address = config.server @ HollowError::Unauthorized)]
    pub server: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ARENA_SEED], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
}

#[derive(Accounts)]
pub struct StartExit<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [PLAYER_SEED, player.wallet.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
}

#[commit]
#[derive(Accounts)]
pub struct CompleteExit<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [PLAYER_SEED, player.wallet.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [PLAYER_SEED, player.wallet.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = player.wallet)]
    pub user_token: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    #[account(address = config.admin @ HollowError::Unauthorized)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Account<'info, Config>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, seeds = [TREASURY_SEED], bump)]
    pub treasury: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub to: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[vrf]
#[derive(Accounts)]
pub struct RequestScatter<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [ARENA_SEED], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
    /// CHECK: MagicBlock VRF oracle queue.
    #[account(mut, address = ephemeral_vrf_sdk::consts::DEFAULT_EPHEMERAL_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct CallbackScatter<'info> {
    #[account(mut, seeds = [ARENA_SEED], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
}

// ───────────────────────────── events & errors ─────────────────────────────

#[event]
pub struct Joined {
    pub wallet: Pubkey,
    pub stake: u64,
    pub worm: u64,
    pub scatter: u64,
    pub fee: u64,
}

#[event]
pub struct Died {
    pub wallet: Pubkey,
    pub killer: Pubkey,
    pub spilled: u64,
}

#[event]
pub struct ExitStarted {
    pub wallet: Pubkey,
    pub balance: u64,
}

#[event]
pub struct CashedOut {
    pub wallet: Pubkey,
    pub amount: u64,
}

#[event]
pub struct ScatterSeed {
    pub seed: [u8; 32],
}

#[error_code]
pub enum HollowError {
    #[msg("Bad parameters")]
    BadParams,
    #[msg("Stake below minimum")]
    StakeTooSmall,
    #[msg("Already in a round")]
    AlreadyPlaying,
    #[msg("Not alive")]
    NotAlive,
    #[msg("Not cashing out")]
    NotExiting,
    #[msg("Cash-out countdown not finished")]
    TooEarly,
    #[msg("Nothing to withdraw")]
    NotWithdrawable,
    #[msg("Not allowed")]
    Unauthorized,
    #[msg("Pellet pool empty")]
    PoolEmpty,
    #[msg("Insufficient balance")]
    Insufficient,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Money invariant broken")]
    Invariant,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_matches_the_game_server() {
        // Same cases as packages/sim money.test.ts (cents).
        assert_eq!(split_stake(100, 100, 5000), (1, 50, 49));
        assert_eq!(split_stake(1000, 100, 5000), (10, 495, 495));
        assert_eq!(split_stake(100, 0, 5000), (0, 50, 50));
        for s in [100u64, 137, 200, 999, 5000, 1_000_000] {
            let (f, w, sc) = split_stake(s, 100, 5000);
            assert_eq!(f + w + sc, s);
        }
    }
}
