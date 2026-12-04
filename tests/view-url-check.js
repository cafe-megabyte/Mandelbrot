const {createView,decimalFixed,fixedDecimal,viewFragment,viewFromFragment,probePoints,sampledIterations,standardIterations}=new Function(
  readText('web/view.js').replace(/^export /gm,'')+
  '\nreturn {createView,decimalFixed,fixedDecimal,viewFragment,viewFromFragment,probePoints,sampledIterations,standardIterations};')();
const assert=(ok,message)=>{if(!ok)throw new Error(message);};
const snapshot=view=>view.snapshot(1000,800,2000,1600);
function samePoint(a,b){
  const bits=Math.max(a.bits,b.bits);
  for(const key of ['real','imag'])assert(
    (BigInt(a[key])<<BigInt(bits-a.bits))===(BigInt(b[key])<<BigInt(bits-b.bits)),`Lost ${key} coordinate`);
  assert(a.zoom===b.zoom,'Lost zoom level');
  assert(a.mantissa===b.mantissa && a.exponent===b.exponent && a.iterations===b.iterations,'Changed rendering scale');
}
let checks=0;
function roundtrip(view){
  const before=snapshot(view),fragment=viewFragment(before),restored=createView();
  const target=viewFromFragment(fragment);if(target)restored.set(target);
  samePoint(before,snapshot(restored));++checks;
  assert(!/[eE]/.test(fragment.split('&zoom=')[0]),'Coordinate is not a plain decimal');
  return fragment;
}
const view=createView();
assert(viewFragment(snapshot(view))==='','Default view should have a clean URL');roundtrip(view);
for(const target of [
  {real:'-0.75',imag:'0.1',zoom:7},
  {real:'-0.743643887037151',imag:'0.13182590420533',zoom:40.125},
  {real:'-2',imag:'1e-450',zoom:1600},
  {real:'0',imag:'-1e-1200',zoom:4000}
]){
  view.set(target);roundtrip(view);
  view.change(1,{x:500,y:400},{x:501,y:399},1000,800);roundtrip(view);
}
// A previous deep zoom leaves extra coordinate bits even after zooming out.
// All of them must survive without a separate precision parameter in the URL.
view.set({real:'-0.75',imag:'0.1',zoom:1600});
view.change(1,{x:500,y:400},{x:501,y:400},1000,800);
view.change(2**-1000,{x:500,y:400},{x:500,y:400},1000,800);roundtrip(view);
view.set({real:'-0.75',imag:'0.1',zoom:7});const compact=viewFragment(snapshot(view));
assert(viewFromFragment(compact).zoom===7,'URL reload failed');
for(const fragment of ['', '#other=1', '#x=0&y=0', '#x=&y=0&zoom=7',
  '#x=NaN&y=0&zoom=7', '#x=0&y=Infinity&zoom=7', '#x=1e999999999&y=0&zoom=7',
  '#x=0&y=0&zoom=', '#x=0&y=0&zoom=-1', '#x=0&y=0&zoom=Infinity',
  '#x=0&y=0&zoom=1e100', '#x=0&x=1&y=0&zoom=7', '#x=%ZZ&y=0&zoom=7'])
  assert(viewFromFragment(fragment)===null,`Accepted malformed URL: ${fragment}`);
// Iteration limits: standard has no parameter; sampled and manual round-trip.
for(const [fragment,mode,manual] of [['#x=0.25&y=0&zoom=3','standard',null],['#x=0.25&y=0&zoom=3&iter=standard','standard',null],
  ['#x=0.25&y=0&zoom=3&iter=sampled','sampled',null],['#x=0.25&y=0&zoom=3&iter=50000','manual',50000],
  ['#iter=16&x=0.25&y=0&zoom=3','manual',16],['#x=0.25&y=0&zoom=3&iter=10000000','manual',10000000]]){
  const target=viewFromFragment(fragment);
  assert(target?.iterationMode===mode && target.manualIterations===manual,`Iteration parameter: ${fragment}`);
  view.set(target);const current=snapshot(view);
  assert(current.iterationMode===mode && current.iterations===(manual ?? current.standardIterations),`Snapshot limit: ${fragment}`);
  const again=viewFromFragment(viewFragment(current));
  assert(again.iterationMode===mode && again.manualIterations===manual,`Iteration round trip: ${fragment}`);
  ++checks;
}
view.set(viewFromFragment('#x=0.25&y=0&zoom=3&iter=777'));
view.change(2,{x:500,y:400},{x:500,y:400},1000,800);
assert(snapshot(view).iterations===777 && /&iter=777$/.test(viewFragment(snapshot(view))),'Navigation changed a manual limit');
assert(createView(snapshot(view)).snapshot(1000,800,2000,1600).iterations===777,'Restored view lost its manual limit');
view.reset();assert(snapshot(view).iterationMode==='standard' && viewFragment(snapshot(view))==='','Reset kept a manual limit');
view.set({iterationMode:'sampled'});assert(viewFragment(snapshot(view))==='#x=-0.75&y=0&zoom=0&iter=sampled','Sampled default view link');
for(const fragment of ['#x=0&y=0&zoom=1&iter=','#x=0&y=0&zoom=1&iter=15','#x=0&y=0&zoom=1&iter=10000001',
  '#x=0&y=0&zoom=1&iter=auto','#x=0&y=0&zoom=1&iter=1.5','#x=0&y=0&zoom=1&iter=-20','#x=0&y=0&zoom=1&iter=1e5',
  '#x=0&y=0&zoom=1&iter=manual','#x=0&y=0&zoom=1&iter=20&iter=30'])
  assert(viewFromFragment(fragment)===null,`Accepted malformed iteration limit: ${fragment}`);
// Standard budgets are unchanged; the user-reported view steps at 33.7/33.8.
assert(standardIterations(33.7,1800,1600)===9216 && standardIterations(33.8,1800,1600)===9472,'Standard budget changed');
view.set({real:'0.25000011',imag:'0',zoom:33.7});
assert(snapshot(view).iterations===standardIterations(33.7,2000,1600),'Snapshot and standardIterations differ');
{
  const probe=snapshot(view),points=probePoints(probe,2000,1600);
  assert(points.length===9 && JSON.stringify(points)===JSON.stringify(probePoints(probe,2000,1600)),'Probe points are not deterministic');
  assert(points.every(point=>point.bits===probe.bits && BigInt(point.imag)!==0n),'Probe points left the raster grid');
  const interior=createView();interior.set({real:'-0.1',imag:'0.1',zoom:20});
  assert(!probePoints(snapshot(interior),2000,1600).length,'Cardioid interior was probed');
  const axis=createView();axis.set({real:'-1.5',imag:'0',zoom:0});
  // The middle row is exactly real: -1.5 and -0.5 are members, -2.5 escapes.
  const axisPoints=probePoints(snapshot(axis),2001,1601);
  assert(axisPoints.length===7 && axisPoints.filter(point=>BigInt(point.imag)===0n).length===1,'Exactly real member was probed');
}
for(const [standard,escapes,iterations] of [[9216,[9470,0,-1],12032],[9216,[0,-1],9216],[9216,[100],9216],[9216,[],9216],[512,[2048],2560]])
  assert(sampledIterations(standard,escapes).iterations===iterations,`Sampled limit for ${escapes}`);
// Colourings: the default adds nothing to a link, so old links are generated
// unchanged; binary/distance round-trip; a colour change keeps the view.
{
  const colours=createView();colours.set({real:'-0.5',imag:'0.25',zoom:3});
  const plain=viewFragment(snapshot(colours));
  assert(plain==='#x=-0.5&y=0.25&zoom=3' && snapshot(colours).colouring==='smooth','Default colouring changed the link');
  assert(viewFromFragment(plain).colouring==='smooth' && viewFromFragment('#x=0&y=0&zoom=1&color=smooth').colouring==='smooth','Default colouring');
  for(const colouring of ['binary','distance','bw']){
    colours.setColouring(colouring);
    const link=viewFragment(snapshot(colours));
    assert(link===`#x=-0.5&y=0.25&zoom=3&color=${colouring}`,`${colouring} link`);
    const parsed=viewFromFragment(link);assert(parsed.colouring===colouring,`${colouring} round trip`);
    const restored=createView();restored.set(parsed);samePoint(snapshot(restored),snapshot(colours));
    assert(snapshot(restored).colouring===colouring && createView(snapshot(colours)).snapshot(10,10).colouring===colouring,`${colouring} restore`);
  }
  colours.set({iterationMode:'sampled',colouring:'binary'});
  assert(viewFragment(snapshot(colours))==='#x=-0.75&y=0&zoom=0&iter=sampled&color=binary','Start view with options');
  colours.setColouring('smooth');assert(viewFragment(snapshot(colours))==='#x=-0.75&y=0&zoom=0&iter=sampled','Back to smooth');
  colours.reset();assert(snapshot(colours).colouring==='smooth' && viewFragment(snapshot(colours))==='','Reset kept a colouring');
  for(const fragment of ['#x=0&y=0&zoom=1&color=','#x=0&y=0&zoom=1&color=rainbow','#x=0&y=0&zoom=1&color=binary&color=distance'])
    assert(viewFromFragment(fragment)===null,`Accepted malformed colouring: ${fragment}`);
}
const signed=viewFromFragment('#x=%2B0.5&y=-0.125&zoom=1.5');
assert(signed?.real==='+0.5' && signed.imag==='-0.125' && signed.zoom===1.5,'Encoded coordinate failed');
for(const bits of [0,1,32,160,1760])for(const value of [0n,1n,-1n,3n,-17n,(1n<<BigInt(bits))+1n])
  assert(decimalFixed(fixedDecimal(value,bits),bits)===value,'Decimal codec changed a fixed-point integer');
report(`URL coordinates and iteration limits round-trip exactly (${checks} views, fractional zoom, deep pans through 2^4000, zoom-out guard bits); invalid links fall back safely.`);
var testDone=true;
