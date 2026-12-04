var testDone=false;
(async()=>{
  const requireWorker=(value,message)=>{if(!value)throw Error(message);};
  const {writeCentre,createView}=new Function(readText('web/view.js').replace(/^export /gm,'')+'\nreturn {writeCentre,createView};')();
  const source=readText('web/preview-worker.js').replace(/^import .*$/gm,'');
  const colouring=new Function(readText('web/colouring.js').replace(/^export /gm,'')+'\nreturn {blackWhite,colourTile,usesRaw};')();
  const module=new WebAssembly.Module(new Uint8Array(moduleBytes)),messages=[];
  let loseDevice,destroyed=false,submissionCount=0,uniformWords;
  class Canvas {
    constructor(width,height){this.width=width;this.height=height;}
    getContext(type){return type==='webgpu'?{configure(){},getCurrentTexture:()=>({createView(){return {};}})}:
      {putImageData:image=>{this.pixels=image.data.slice();}};}
    transferToImageBitmap(){return {pixels:this.pixels,close(){}};}
  }
  const device={lost:new Promise(resolve=>{loseDevice=resolve;}),destroy(){destroyed=true;},
    createShaderModule:()=>({getCompilationInfo:async()=>({messages:[]})}),
    createRenderPipelineAsync:async()=>({getBindGroupLayout(){return {};}}),
    createBuffer:()=>({}),createBindGroup:()=>({}),
    createCommandEncoder:()=>({beginRenderPass:()=>({setPipeline(){},setBindGroup(){},draw(){},end(){}}),finish(){return {};}}),
    queue:{writeBuffer(buffer,offset,data){uniformWords=new Uint32Array(data.buffer.slice(0));},submit(){++submissionCount;},onSubmittedWorkDone:async()=>{}}};
  const self={navigator:{gpu:{requestAdapter:async()=>({requestDevice:async()=>device}),getPreferredCanvasFormat:()=> 'rgba8unorm'}},
    postMessage:message=>messages.push(message)};
  class Channel{constructor(){this.port1={close(){}};this.port2={close(){},postMessage:()=>Promise.resolve().then(()=>this.port1.onmessage())};}}
  new Function('writeCentre','blackWhite','colourTile','usesRaw','self','navigator','OffscreenCanvas','GPUBufferUsage','ImageData','performance','MessageChannel',source)(
    writeCentre,colouring.blackWhite,colouring.colourTile,colouring.usesRaw,self,self.navigator,Canvas,{UNIFORM:64,COPY_DST:8},
    class{constructor(data){this.data=data;}},{now:()=>0},Channel);
  await self.onmessage({data:{type:'init',module,gpu:true}});
  requireWorker(messages.at(-1).gpu===true,'GPU pipeline did not initialize');
  const view=createView().snapshot(16,8);
  await self.onmessage({data:{type:'render',id:1,backend:'webgpu',width:16,height:8,view}});
  requireWorker(messages.at(-1).backend==='webgpu' && submissionCount===1,'GPU result was not transferred');
  requireWorker(uniformWords[5]===view.iterations && uniformWords[6]===0,'GPU preview uniform lost the smooth mode');
  // The shader's colouring mode follows the view (0 smooth, 1 binary, 2 distance, 3 black and white).
  for(const [name,mode] of [['binary',1],['distance',2],['bw',3]]) {
    await self.onmessage({data:{type:'render',id:10+mode,backend:'webgpu',width:16,height:8,view:{...view,colouring:name}}});
    requireWorker(uniformWords[6]===mode,`GPU preview mode for ${name}`);
  }
  const gpuSubmissions=submissionCount;
  loseDevice();await Promise.resolve();
  await self.onmessage({data:{type:'render',id:2,backend:'webgpu',width:16,height:8,view}});
  requireWorker(messages.at(-1).type==='unavailable' && submissionCount===gpuSubmissions,'Lost device was submitted more GPU work');
  await self.onmessage({data:{type:'render',id:3,backend:'wasm',width:16,height:8,view}});
  const result=messages.find(message=>message.id===3 && message.type==='preview');
  requireWorker(result?.backend==='wasm' && result.bitmap.pixels.length===16*8*4 &&
    result.bitmap.pixels.some((value,index)=>index%4!==3 && value>0),'Device loss did not leave the real WASM preview usable');
  const accurate=new WebAssembly.Instance(module,{}).exports;
  accurate.configure_view(16,8,view.centreReal,view.centreImag,view.mantissa*2**view.exponent,view.iterations);
  accurate.render_tile(0,0,16,8);
  const expected=new Uint8Array(accurate.memory.buffer,accurate.output_address(),16*8*4);
  requireWorker(result.bitmap.pixels.every((value,index)=>value===expected[index]),'Preview changed the original WASM pixels');
  // WASM previews: black and white maps the default pixels; binary and distance
  // wait for the raw module, then match the final render's colouring.
  await self.onmessage({data:{type:'render',id:20,backend:'wasm',width:16,height:8,view:{...view,colouring:'bw'}}});
  const bw=messages.find(message=>message.id===20 && message.type==='preview');
  requireWorker(bw && bw.bitmap.pixels.every((value,index)=>value===(expected[index-index%4]===0&&expected[index-index%4+1]===0&&
    expected[index-index%4+2]===0?(index%4===3?255:0):255)),'Black and white preview differs from the default pixels');
  const deepish={...createView().snapshot(64,32),colouring:'distance'};
  await self.onmessage({data:{type:'render',id:21,backend:'wasm',width:64,height:32,view:deepish}});
  requireWorker(!messages.some(message=>message.id===21 && message.type==='preview') && messages.at(-1).type==='done',
    'Distance preview ran without the raw module');
  const rawModule=new WebAssembly.Module(new Uint8Array(readBytes('build/internal/wasm/engine-simd-raw.wasm')));
  await self.onmessage({data:{type:'raw-module',module:rawModule}});
  for(const [id,name] of [[22,'distance'],[23,'binary']]) {
    const target={...deepish,colouring:name};
    await self.onmessage({data:{type:'render',id,backend:'wasm',width:64,height:32,view:target}});
    const preview=messages.find(message=>message.id===id && message.type==='preview');
    const direct=new WebAssembly.Instance(rawModule,{}).exports;
    direct.configure_view(64,32,target.centreReal,target.centreImag,target.mantissa*2**target.exponent,target.iterations);
    direct.render_tile(0,0,64,32);
    const memory=direct.memory.buffer,reference=new Uint8Array(64*32*4);
    colouring.colourTile(name,reference,new Uint32Array(memory,direct.output_address(),2048),new Float32Array(memory,direct.raw_real_address(),2048),
      new Float32Array(memory,direct.raw_imag_address(),2048),64,32,{centreReal:target.centreReal,centreImag:target.centreImag,
        spacing:target.mantissa*2**target.exponent,frameWidth:64,frameHeight:32,x:0,y:0},{x:0,y:0,width:64,height:32});
    requireWorker(preview && preview.bitmap.pixels.every((value,index)=>Math.abs(value-reference[index])<=1),
      `${name} WASM preview differs from the final colouring`);
  }
  const canceled=self.onmessage({data:{type:'render',id:4,backend:'wasm',width:160,height:80,view}});
  await Promise.resolve();await self.onmessage({data:{type:'cancel',id:4}});await canceled;
  requireWorker(!messages.some(m=>m.id===4&&m.type==='preview') && messages.at(-1).type==='done','Canceled CPU work did not yield and acknowledge');
  requireWorker(!destroyed,'Device loss test unexpectedly destroyed a healthy device');
  report('Preview worker: colouring modes (GPU uniform, WASM black and white, raw binary/distance), GPU pipeline/result ownership, lost-device rejection and real WASM bitmap fallback passed.');
  testDone=true;
})().catch(error=>report(String(error.stack||error)));
