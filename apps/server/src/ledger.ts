/**
 * Where a player's money lives outside a round.
 *
 * - `MemoryLedger` (now): fake demo credits per browser token.
 * - On-chain (programs/worm): `debit` = `join` (deposit into the vault PDA, Player account delegated
 *   to the Ephemeral Rollup), `credit` = `complete_exit` (commit + undelegate, then `withdraw`
 *   pays the balance out of the vault). The game server calls the same two methods either way.
 */
export interface LedgerBackend {
  readonly name: string;
  credits(token: string): number;
  /** Take `amount` cents for a stake. Returns false if the wallet can't afford it. */
  debit(token: string, amount: number): boolean;
  /** Pay `amount` cents back after a successful cash-out. */
  credit(token: string, amount: number): void;
  /** Demo only: refill an empty wallet. */
  faucet?(token: string): void;
}

export class MemoryLedger implements LedgerBackend {
  readonly name = "memory (demo credits)";
  private readonly wallets = new Map<string, number>();
  constructor(private readonly startCredits: number) {}

  credits(token: string): number {
    if (!this.wallets.has(token)) this.wallets.set(token, this.startCredits);
    return this.wallets.get(token)!;
  }

  debit(token: string, amount: number): boolean {
    const have = this.credits(token);
    if (amount <= 0 || have < amount) return false;
    this.wallets.set(token, have - amount);
    return true;
  }

  credit(token: string, amount: number): void {
    this.wallets.set(token, this.credits(token) + amount);
  }

  faucet(token: string): void {
    if (this.credits(token) < this.startCredits) this.wallets.set(token, this.startCredits);
  }
}
