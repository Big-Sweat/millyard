/* A deck of any size for timing: a block of quadratic tets on a block of quadratic bricks, with contact, loads and node temperatures.
   big(n) -> Buffer; n = 12 is about 4 MB, n = 36 about 105 MB.   node tests/decks/big.js 36    times opening one and shows the memory it took. */
const big = module.exports = function (n) {
const out=[];let buf=[];const put=(s)=>{buf.push(s);if(buf.length>20000){out.push(Buffer.from(buf.join('\n')+'\n'));buf=[];}};
const w=(v,n)=>String(v).padStart(n),e9=(v)=>{const [m,e]=v.toExponential(9).split('e');return (m+'E'+e[0]+e.slice(1).padStart(3,'0')).padStart(20);};
const N=2*n+1; let id=0;const A=new Int32Array(N**3),B=new Int32Array(N**3);
put('/batch\n/title,big\n/units,MPA\n/prep7\n/com,*********** Nodes for the whole assembly ***********\nnblock,3\n(1i9,3e20.9e3)');
const at=(i,j,k)=>i+N*(j+N*k),h=100/N;
for(let k=0;k<N;k++)for(let j=0;j<N;j++)for(let i=0;i<N;i++){A[at(i,j,k)]=++id;put(w(id,9)+e9(i*h)+e9(j*h)+e9(k*h));}
for(let k=0;k<N;k++)for(let j=0;j<N;j++)for(let i=0;i<N;i++){if((i&1)+(j&1)+(k&1)>1)continue;B[at(i,j,k)]=++id;put(w(id,9)+e9(i*h)+e9(j*h)+e9((N-1)*h+k*h));}
put('-1\n/com,*********** Elements for Body 1 "Tets" ***********\net,1,187\neblock,10,,,1\n(15i9)');let el=0;
const T=[[0,1,3,7],[0,1,7,5],[0,5,7,4],[0,3,2,7],[0,2,6,7],[0,6,4,7]],c=(q)=>[q&1,(q>>1)&1,q>>2];
for(let k=0;k<n;k++)for(let j=0;j<n;j++)for(let i=0;i<n;i++)for(const t of T){const p=t.map(q=>{const [a,b,d]=c(q);return [2*i+2*a,2*j+2*b,2*k+2*d];}),m=[[0,1],[1,2],[2,0],[0,3],[1,3],[2,3]].map(([a,b])=>p[a].map((x,q)=>(x+p[b][q])/2));put([++el,1,1,1,0,...p.concat(m).map(q=>A[at(...q)])].map(v=>w(v,9)).join(''));}
put('-1\n/com,*********** Elements for Body 2 "Bricks" ***********\net,2,186\neblock,19,solid,,1\n(19i9)');
const Q=[[0,0,0],[2,0,0],[2,2,0],[0,2,0],[0,0,2],[2,0,2],[2,2,2],[0,2,2],[1,0,0],[2,1,0],[1,2,0],[0,1,0],[1,0,2],[2,1,2],[1,2,2],[0,1,2],[0,0,1],[2,0,1],[2,2,1],[0,2,1]];
for(let k=0;k<n;k++)for(let j=0;j<n;j++)for(let i=0;i<n;i++){const v=[2,2,2,2,0,0,0,0,20,0,++el,...Q.map(q=>B[at(2*i+q[0],2*j+q[1],2*k+q[2])])];put(v.slice(0,19).map(x=>w(x,9)).join(''));put(v.slice(19).map(x=>w(x,9)).join(''));}
put('-1\ntoffst,273.15\ntref,22.\nMP,DENS,1,7.85e-09,\nMP,EX,1,200000,\nMP,NUXY,1,0.3,\nMP,ALPX,1,1.2e-5\nMP,EX,2,70000,\nMP,NUXY,2,0.3,\n/com,*********** Create Contact "Bonded" ***********\n*set,tid,4\n*set,cid,3\nr,tid\nr,cid\net,tid,170\net,cid,174\nkeyo,cid,12,5\nkeyo,cid,2,1\nrmod,cid,3,10.\neblock,10,,,1\n(15i9)');
const qf=[[0,0],[2,0],[2,2],[0,2],[1,0],[2,1],[1,2],[0,1]];
for(let j=0;j<n;j++)for(let i=0;i<n;i++)put([++el,3,3,3,0,...[[0,1,3],[0,3,2]].slice(0,1).flatMap(()=>[A[at(2*i,2*j,N-1)],A[at(2*i+2,2*j,N-1)],A[at(2*i+2,2*j+2,N-1)],A[at(2*i+2,2*j+2,N-1)],A[at(2*i+1,2*j,N-1)],A[at(2*i+2,2*j+1,N-1)],A[at(2*i+2,2*j+2,N-1)],A[at(2*i+1,2*j+1,N-1)]])].map(v=>w(v,9)).join('')+'\n'+[++el,3,3,3,0,A[at(2*i,2*j,N-1)],A[at(2*i+2,2*j+2,N-1)],A[at(2*i,2*j+2,N-1)],A[at(2*i,2*j+2,N-1)],A[at(2*i+1,2*j+1,N-1)],A[at(2*i+1,2*j+2,N-1)],A[at(2*i,2*j+2,N-1)],A[at(2*i,2*j+1,N-1)]].map(v=>w(v,9)).join(''));
put('-1\neblock,10,,,1\n(15i9)');for(let j=0;j<n;j++)for(let i=0;i<n;i++)put([++el,4,3,3,0,...qf.map(q=>B[at(2*i+q[0],2*j+q[1],0)])].map(v=>w(v,9)).join(''));
const F=[];for(let j=0;j<N;j++)for(let i=0;i<N;i++)F.push(A[at(i,j,0)]);put('-1\n/com,*********** Fixed Supports ***********\nCMBLOCK,_FIXEDSU,NODE,'+F.length+'\n(8i10)');for(let i=0;i<F.length;i+=8)put(F.slice(i,i+8).map(x=>w(x,10)).join(''));
put('cmsel,s,_FIXEDSU\nd,all,all\nnsel,all\n/com,*********** Define Pressure Using Surface Effect Elements "Pressure" ***********\net,5,154\neblock,10,,,1\n(15i9)');for(let j=0;j<n;j++)for(let i=0;i<n;i++)put([++el,5,5,5,0,...qf.map(q=>B[at(2*i+q[0],2*j+q[1],N-1)])].map(v=>w(v,9)).join(''));
put('-1\nesel,s,type,,5\nsfe,all,1,pres,1,5.\nesel,all\n/com,*********** Imported Body Temperature ***********');
for(let i=1;i<=id;i+=1)put('bf,'+i+',temp,'+(22+i*1e-4).toFixed(4));
put('/solu\nantype,0\ntime,1.\nsolve\nfinish');out.push(Buffer.from(buf.join('\n')+'\n'));return Object.assign(Buffer.concat(out),{nodes:id,elements:el});
};
if (require.main === module) (async () => {
  const TR = require('../load'), u = big(+process.argv[2] || 36), t = Date.now(), r = await TR.io.readers.apdl('big.dat', u, {}), a = Date.now(), g = TR.geom.build(r.doc, r.assets), m = await TR.mesh.build(r.doc, g, () => {});
  console.log((u.length / 1e6).toFixed(0) + ' MB: read in ' + ((a - t) / 1000).toFixed(1) + ' s, mesh ready ' + ((Date.now() - a) / 1000).toFixed(1) + ' s later, ' + m.nn + ' nodes, ' + (process.resourceUsage().maxRSS / 1024).toFixed(0) + ' MB of memory at most'); console.log(r.warnings[0]);
})();
