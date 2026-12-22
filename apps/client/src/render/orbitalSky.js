// From the AshfallSky pack (Sky.mjs): a procedural orbital sky drawn on a 2D canvas behind the game.
// Pass camera right, up, forward (world-space unit arrays) and vertical FOV in radians.
// This layer takes no camera position. Place it behind the transparent game canvas.
// `auto: false` leaves breaking the planets to the caller (see SkyShow in skyShow.ts).
function OrbitalSky(canvas,{gallery=true,preview=false,auto=true}={}){
 const c=canvas.getContext('2d'),tau=2*Math.PI
 let seed=8234, rnd=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)
 const {cos,sin,sqrt,exp,max,min,abs}=Math
 const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
 function direction(l,b){return [sin(l)*cos(b),sin(b),-cos(l)*cos(b)]}
 const bodies=[[.39,-.12],[-1.71,-.17],[1.83,-.066],[-.37,.19]].map(([l,b])=>[direction(l,b),direction(l+Math.PI/2,0)])
 const stars=[]
 for(let i=0;i<3650;i++){
 const l=rnd()*tau,b=Math.asin(2*rnd()-1),v=direction(l,b)
 if(bodies.slice(1).some(([a])=>dot(v,a)>.99956))continue
 const br=rnd()**5
 stars.push([v,br,rnd()*tau,.65+rnd()*1.7,rnd()*tau,rnd()])
 }
 function bitmap(w,h=w){
 const q=canvas.cloneNode(false);q.width=w;q.height=h;return q.getContext('2d')
 }
 const layers=[]
 for(let color of ['189,191,255','243,234,255','145,185,255']){
 let q=bitmap(48),g=q.createRadialGradient(24,24,0,24,24,24)
 for(let [s,a] of [[0,1],[.13,.94],[.22,.54],[.4,.15],[1,0]])g.addColorStop(s,'rgba('+color+','+a+')')
 q.fillStyle=g;q.fillRect(0,0,48,48);layers.push(q.canvas)
 }
 // A compact, feathered spiral in its own celestial tangent plane.
 let q=bitmap(768)
 q.translate(384,384);q.rotate(-.44);q.scale(1,.46);q.globalCompositeOperation='lighter'
 function cloud(x,y,r,color,a){
 const g=q.createRadialGradient(x,y,0,x,y,r)
 g.addColorStop(0,'rgba('+color+','+a+')');g.addColorStop(.45,'rgba('+color+','+(a*.26)+')');g.addColorStop(1,'rgba('+color+',0)')
 q.fillStyle=g;q.fillRect(x-r,y-r,2*r,2*r)
 }
 cloud(0,0,367,'60,54,170',.34);cloud(0,0,154,'146,83,185',.45)
 for(let i=0;i<5800;i++){
 let r=20+285*rnd(),a=2.45*Math.log(r/40)+Math.PI*(i%2)+(rnd()+rnd()-1)*.54
 let fade=(1-r/312)**1.35,x=cos(a)*r,y=sin(a)*r
 q.globalAlpha=fade*.051;q.drawImage(layers[i%3],x-16,y-16,32,32)
 }
 for(let i=0;i<14500;i++){
 let r=315*sqrt(rnd()),a=2.45*Math.log(r/40)+(i%2)*Math.PI+(rnd()+rnd()-1)*(i%4?1.1:5)
 q.globalAlpha=(1-r/315)*(.26+rnd()*.74);q.fillStyle=i%4?'#a68add':'#ffe0fa'
 q.fillRect(cos(a)*r,sin(a)*r+(rnd()-.5)*17,1+rnd()*2,1+rnd()*2)
 }
 q.globalAlpha=1;cloud(0,0,99,'255,126,211',.52);cloud(0,0,51,'255,201,225',.83);cloud(0,0,18,'255,240,255',.99)
 const spiral=q.canvas
 let show=gallery
 function glow(x,y,r,color,a){
 if(a<.003)return
 let g=c.createRadialGradient(x,y,0,x,y,r)
 g.addColorStop(0,'rgba('+color+',1)');g.addColorStop(.23,'rgba('+color+',.55)');g.addColorStop(.56,'rgba('+color+',.15)');g.addColorStop(1,'rgba('+color+',0)')
 c.globalAlpha=Math.min(a,1);c.fillStyle=g;c.fillRect(x-r,y-r,r*2,r*2)
 }
 function flare(x,y,r,a){
 c.globalAlpha=Math.min(a,1);c.fillStyle='#d4ddff';c.beginPath()
 for(let i=0;i<8;i++){let q=i*tau/8,d=i%2?.082*r:r;c.lineTo(x+d*Math.cos(q),y+d*Math.sin(q))}
 c.closePath();c.fill()
 }
 const clamp=x=>Math.max(0,Math.min(1,x)),smooth=x=>clamp(x)**2*(3-2*clamp(x))
 const worlds=[[405,487,20.5],[1404,350,10]]
 const palette=[['#e0ccff','#776bf7','#29277d','#07062c'],['#ffe2ee','#d892c4','#713575','#150b31'],['#ceffff','#70ceef','#295498','#061335'],['#ffefd9','#ffac80','#a04758','#260f34'],['#eee1ff','#c691ff','#6544bd','#170d40']]
 const pieces=[]
 for(let i=0;i<28;i++){
 let a=i*2.39996,r=19*Math.sqrt((i+.35)/28)
 pieces.push({x:r*Math.cos(a),y:r*Math.sin(a),z:Math.sqrt(400-r*r),spin:rnd()*6-3,speed:rnd(),j:rnd()})
 }
 for(let p of pieces){
 let poly=Array.from({length:72},(_,i)=>[20.6*Math.cos(i*tau/72),20.6*Math.sin(i*tau/72)])
 for(let q of pieces)if(q!==p){
 let side=([x,y])=>(x-(p.x+q.x)/2)*(q.x-p.x)+(y-(p.y+q.y)/2)*(q.y-p.y)
 let out=[]
 poly.forEach((u,i)=>{let v=poly[(i+1)%poly.length],a=side(u),b=side(v)
 if(a<=0)out.push(u)
 if((a<=0)!=(b<=0))out.push(u.map((x,j)=>x+(v[j]-x)*a/(a-b)))})
 poly=out
 }
 p.poly=poly
 }
 const dust=Array.from({length:85},()=>[rnd()*tau,rnd(),rnd(),rnd()])
 function planet(id,t,old,nw){
 const x=0,y=0,s=1
 c.save();c.translate(x,y);c.scale(s,s);c.globalAlpha=1
 const born=smooth((t-7.8)/2.1),type=t<7?old:nw,colors=palette[type]
 const side=id?-1:1,hit=-side*11
 function material(){
 let h=c.createRadialGradient(-13*side,11,0,-13*side,11,38)
 ;[0,.55,.81,.96,1].forEach((k,i)=>h.addColorStop(k,colors[[3,3,2,1,0][i]]))
 return h
 }
 function path(poly){c.beginPath();poly.forEach(([x,y])=>c.lineTo(x,y));c.closePath()}
 function rings(front,progress,alpha){
 if(id)return
 c.save();c.rotate(type===0?-.39:type===2?.28:-.22)
 for(let i=0;i<68;i++){
 let a=(i+.5)*tau/68
 if((Math.sin(a)>0)!==front)continue
 let q=dust[i],k=progress*(.3+q[1]),xx=Math.cos(a)*51,yy=Math.sin(a)*6
 c.save();c.translate(xx*(1+k),yy*(1+3*k)+k*42*(q[2]-.5));c.rotate(k*q[0]);c.translate(-xx,-yy)
 c.globalAlpha=alpha*(.32+q[3]*.46)*(1-smooth(progress*1.1))
 c.lineWidth=1.4;c.strokeStyle=colors[1];c.beginPath();c.ellipse(0,0,51,6,0,a-.048,a+.048);c.stroke()
 c.lineWidth=.65;c.strokeStyle=colors[0];c.beginPath();c.ellipse(0,0,45,4,0,a-.048,a+.048);c.stroke()
 c.restore()
 }
 c.restore()
 }
 if(t>7){
 if(born>0){c.save();c.scale(.7+.3*born,.7+.3*born);rings(false,0,born);c.globalAlpha=born;c.fillStyle=material();c.beginPath();c.arc(0,0,20.6,0,tau);c.fill();rings(true,0,born);c.restore()
 glow(0,0,41,'115,160,255',.42*Math.sin(Math.PI*born))}
 c.restore();return
 }
 let prog=clamp((t-.95)/4.3)
 rings(false,prog,1)
 if(t<.84){c.globalAlpha=1;c.fillStyle=material();c.beginPath();c.arc(0,0,20.6,0,tau);c.fill()}
 for(let p of pieces){
 let dist=Math.hypot(p.x-hit,p.y+6),delay=.84+dist*.055+p.j*.45
 let u=clamp((t-delay)/3.95),e=1-(1-u)**1.5
 let heat=smooth((t-delay+.92)/.6)*(1-smooth(u*1.65))
 let opacity=1-smooth((u-.51)/.49)
 if(opacity<=0)continue
 let a=Math.atan2(p.y+2,p.x-hit*.27)+(p.j-.5)*.7
 let d=(35+65*p.speed)*e,z=1+e*(p.z/20-.46)*.42
 let scale=(1-.63*u)*z
 c.save();c.translate(p.x+Math.cos(a)*d,p.y+Math.sin(a)*d);c.rotate(p.spin*e*2)
 c.scale(scale,scale*(.42+.58*Math.abs(Math.cos(p.spin*4*e))));c.translate(-p.x,-p.y)
 path(p.poly);c.fillStyle=material();c.globalAlpha=opacity;c.fill()
 c.strokeStyle=colors[2];c.globalAlpha=opacity*smooth(u*9);c.lineWidth=1.1;c.stroke()
 if(heat>.01){
 c.globalAlpha=opacity*heat*.65;c.strokeStyle='#f33c13';c.lineWidth=2.1;c.stroke()
 c.globalAlpha=opacity*heat;c.strokeStyle='#ffdc91';c.lineWidth=.83;c.stroke()
 }
 if(u>.02){
 let [v,w]=p.poly;c.beginPath();c.moveTo(...v);c.lineTo(...w);c.lineTo(p.x,p.y);c.closePath()
 c.fillStyle=heat>.35?'#ff7b27':colors[1];c.globalAlpha=opacity*.85;c.fill()
 }
 c.restore()
 }
 rings(true,prog,1)
 c.globalCompositeOperation='lighter'
 for(let [at,ox,oy,amp] of [[.54,hit,-6,.9],[1.4,2,4,.68],[2.35,-hit*.72,-2,1]]){
 let k=t-at,light=smooth((k+.48)/.48)*Math.exp(-3*Math.max(0,k))*amp
 glow(ox,oy,39,'255,70,24',light);glow(ox,oy,15,'255,171,62',light);glow(ox,oy,7,'255,242,180',light*1.7)
 }
 for(let [a,v,b,h] of dust){
 let u=clamp((t-.64-1.8*h)/3.5),d=(12+90*v)*(1-(1-u)**2),alpha=Math.sin(Math.PI*u)**.6
 if(alpha<.01)continue
 c.globalAlpha=alpha;c.fillStyle=b>.55?'#ffac54':'#ff6831'
 c.beginPath();c.arc(Math.cos(a)*d,Math.sin(a)*d,.25+b*.91,0,tau);c.fill()
 }
 c.restore()
 }
 const state=[{start:-20,old:0,nw:0},{start:-20,old:1,nw:1}]
 let next=preview?1.1:2+Math.random()*3,prev=-1
 function draw(t,right,up,forward,fovy){
 const W=canvas.width,H=canvas.height,F=H*.5/Math.tan(fovy/2),cx=W/2,cy=H/2,scale=Math.min(2.8,Math.max(.72,H/760))
 if(auto&&t>=next){
 let id=prev<0?(preview?0:Math.floor(Math.random()*2)):1-prev
 let old=state[id].nw,nw=preview?2+id:(old+1+Math.floor(Math.random()*4))%5
 state[id]={start:t,old,nw};prev=id;next=t+(preview?11.4:11+Math.random()*9)
 }
 c.save();c.globalAlpha=1;c.fillStyle='#03041a';c.fillRect(0,0,W,H)
 function object(i,size,paint){
 let [d,e]=bodies[i],z=dot(forward,d)
 if(z<.08)return
 let px=dot(right,d)/z,py=dot(up,d)/z,x=cx+F*px,y=cy-F*py,r=size*F/Math.sqrt(z)
 if(x< -r||x>W+r||y< -r||y>H+r)return
 let roll=Math.atan2(py*dot(forward,e)-dot(up,e),dot(right,e)-px*dot(forward,e))
 c.save();c.translate(x,y);c.rotate(roll);paint(r);c.restore()
 }
 if(show)object(0,.144,r=>{c.globalCompositeOperation='lighter';c.globalAlpha=.61;c.drawImage(spiral,-r,-r,2*r,2*r)})
 c.globalCompositeOperation='lighter'
 for(let [d,l,p,s,h,k] of stars){
 let z=dot(d,forward);if(z<=0)continue
 let x=cx+F*dot(d,right)/z,y=cy-F*dot(d,up)/z
 if(x< -10||x>W+10||y< -10||y>H+10)continue
 let intensity=.78+.16*sin(p+s*t)+.06*cos(h+.47*t),r=(1.85+2.95*l)*scale
 c.globalAlpha=(.40+.60*l)*intensity
 c.drawImage(layers[k<.4?0:k<.84?1:2],x-r,y-r,2*r,2*r)
 if(l>.953)flare(x,y,6.6*scale*intensity,intensity**3*.58)
 }
 c.globalAlpha=1;c.globalCompositeOperation='source-over'
 for(let i=0;i<2;i++)object(i+1,i?.105:.165,r=>{
 const a=state[i];c.scale(r/110,r/110);planet(i,t-a.start,a.old,a.nw)
 })
 object(3,.008,r=>{let g=c.createRadialGradient(r*.48,r*.29,0,r*.48,r*.29,r*1.52);g.addColorStop(0,'#04041b');g.addColorStop(.8,'#0b0c2b');g.addColorStop(1,'#93b2ff');c.fillStyle=g;c.beginPath();c.arc(0,0,r,0,tau);c.fill()})
 c.restore()
 }
 draw.breakPlanet=(id,t)=>{if(id!==0&&id!==1)return;let a=state[id];if(t-a.start<10)return;state[id]={start:t,old:a.nw,nw:(a.nw+1+Math.floor(Math.random()*4))%5};prev=id;next=t+11+Math.random()*9}
 draw.bodies=bodies
 // Forms planet `id` (0 or 1) at a new place in the sky: direction d, with e its sideways axis.
 draw.form=(id,t,d,e)=>{bodies[id+1]=[d,e];let k=(state[id].nw+1+Math.floor(Math.random()*4))%5;state[id]={start:t-7.6,old:k,nw:k}}
 draw.setGalaxy=value=>show=!!value
 draw.fromCamera=(seconds,camera)=>{
 camera.updateWorldMatrix(true,false)
 const m=camera.matrixWorld.elements,axis=(i,s)=>{let n=s/Math.hypot(m[i],m[i+1],m[i+2]);return [m[i]*n,m[i+1]*n,m[i+2]*n]}
 draw(seconds,axis(0,1),axis(4,1),axis(8,-1),camera.getEffectiveFOV()*Math.PI/180)
 }
 return draw
}

export { OrbitalSky }
