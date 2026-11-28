import { bakeMountainTextures, specialUniforms } from './special.js';

// 兼容处理仅作用于内存中的编译文本。web/examples 中的副本和原工程文件均不重写。
export function adaptGLSL(source) {
  let text = source.replace(/^\uFEFF/,'').replace(/^[ \t]*#version[^\r\n]*(?:\r?\n|$)/gm,'\n');
  text = text.replace(/\b((?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)[fF]\b/g,(_,value) => /[.eE]/.test(value) ? value : value+'.0');
  text = text.replace(/\btexture2D\s*\(/g,'texture(').replace(/\btextureCube\s*\(/g,'texture(');
  return '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\nprecision highp sampler3D;\nprecision highp samplerCube;\nprecision highp sampler2DShadow;\n#line 1\n'+text;
}

export function createProgram(gl, vertex, fragment, label) {
  const shaders = [];
  let program;
  try {
    for (const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader = gl.createShader(type); shaders.push(shader);
      gl.shaderSource(shader,adaptGLSL(source)); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(`${label} ${type === gl.VERTEX_SHADER ? '顶点' : '片元'}编译失败\n${gl.getShaderInfoLog(shader)}`);
    }
    program = gl.createProgram();
    shaders.forEach(shader => gl.attachShader(program,shader)); gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(`${label} 链接失败\n${gl.getProgramInfoLog(program)}`);
    return program;
  } catch (error) { if (program) gl.deleteProgram(program); throw error; }
  finally { shaders.forEach(shader => gl.deleteShader(shader)); }
}

const textCache = new Map();
async function textFile(url, signal) {
  if (textCache.has(url)) return textCache.get(url);
  const response = await fetch(url,{signal});
  if (!response.ok) throw new Error(`无法加载 ${url} (${response.status})`);
  const text = await response.text(); textCache.set(url,text); return text;
}
function abort(signal) { if (signal?.aborted) throw new DOMException('已切换示例','AbortError'); }

// 每个运行实例只保留当前页的程序、缓冲和特殊资源，分页切换时统一释放。
export class GalleryRuntime {
  constructor(gl, id, {signal, onProgress = () => {}} = {}) {
    this.gl = gl; this.id = id; this.signal = signal; this.onProgress = onProgress;
    this.programs = []; this.targets = []; this.uniforms = new WeakMap();
    this.vao = gl.createVertexArray(); this.width = 0; this.height = 0;
    this.frame = 0; this.look = [0,0]; this.channels = [];
    this._disposed = false;
    this.floatColor = Boolean(gl.getExtension('EXT_color_buffer_float'));
    this.floatLinear = Boolean(gl.getExtension('OES_texture_float_linear'));
  }
  loadShader(name) { return textFile(new URL(`./examples/${this.id}/shader/${name}`,import.meta.url).href,this.signal); }
  async initialize() {
    abort(this.signal);
    this.vertex = await this.loadShader('vertex.glsl');
    const fragment = await this.loadShader('fragment.glsl');
    if (this.id === '007') {
      const common = await this.loadShader('Common.glsl');
      this.image = this.makeProgram(common+'\n'+fragment,'Image');
      this.mountain = await bakeMountainTextures(this.gl,{
        loadShader:name => this.loadShader(name),
        createProgram:(source,label) => createProgram(this.gl,this.vertex,source,label),
        signal:this.signal, onProgress:this.onProgress,
      });
      this.channels = this.mountain.channels;
    } else {
      this.image = this.makeProgram(fragment,'Image');
      if (['004','008','009'].includes(this.id)) this.bufferA = this.makeProgram(await this.loadShader('BufferA.glsl'),'Buffer A');
      if (this.id === '004') { this.bufferB = this.makeProgram(await this.loadShader('BufferB.glsl'),'Buffer B'); this.noise = this.createNoise(); }
      if (this.id === '009') {
        const [{createScene009},vertex,fragment,depth] = await Promise.all([
          import('./scene.js'),this.loadShader('scene.vert.glsl'),this.loadShader('scene.glsl'),this.loadShader('depth.glsl'),
        ]);
        abort(this.signal);
        this.scene = createScene009(this.gl,{vertex:adaptGLSL(vertex),fragment:adaptGLSL(fragment),depth:adaptGLSL(depth)});
      }
    }
    abort(this.signal);
    this.reset();
    return this;
  }
  makeProgram(source,label) {
    abort(this.signal);
    const program = createProgram(this.gl,this.vertex,source,`${this.id} / ${label}`);
    this.programs.push(program); return program;
  }
  createNoise() {
    const gl = this.gl, data = new Float32Array(256*256*4);
    let seed = 9419;
    for (let i = 0; i < data.length; i += 4) {
      seed = (Math.imul(seed,1664525)+1013904223)>>>0;
      const value = seed/4294967295; data[i]=data[i+1]=data[i+2]=value; data[i+3]=1;
    }
    const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,texture);
    const useFloat = this.floatLinear;
    gl.texImage2D(gl.TEXTURE_2D,0,useFloat ? gl.RGBA32F : gl.RGBA8,256,256,0,gl.RGBA,useFloat ? gl.FLOAT : gl.UNSIGNED_BYTE,useFloat ? data : new Uint8Array(data.map(value => value*255)));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.REPEAT);
    return {texture,target:gl.TEXTURE_2D,width:256,height:256,depth:1};
  }

  target(width,height,{half=false,repeat=false,depth=false,samples=0} = {}) {
    const gl = this.gl;
    if (half && !this.floatColor) throw new Error('该示例需要 EXT_color_buffer_float 浮点渲染支持。');
    const internal = half ? gl.RGBA16F : gl.RGBA8;
    const type = half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texImage2D(gl.TEXTURE_2D,0,internal,width,height,0,gl.RGBA,type,null);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
    const resources = {texture,framebuffer,drawFramebuffer:framebuffer,width,height,depth:1,target:gl.TEXTURE_2D,renderbuffers:[]};
    this.targets.push(resources);
    if (depth && !samples) {
      const buffer = gl.createRenderbuffer(); resources.renderbuffers.push(buffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER,buffer); gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,width,height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,buffer);
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('无法创建示例渲染缓冲。');
    if (depth && samples) {
      const supported = gl.getInternalformatParameter(gl.RENDERBUFFER,internal,gl.SAMPLES) || [];
      const count = Math.min(samples,Math.max(0,...supported));
      if (count > 0) {
        const msaa = gl.createFramebuffer(); resources.drawFramebuffer = msaa;
        gl.bindFramebuffer(gl.FRAMEBUFFER,msaa);
        for (const [format,attachment] of [[internal,gl.COLOR_ATTACHMENT0],[gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]) {
          const buffer = gl.createRenderbuffer(); resources.renderbuffers.push(buffer);
          gl.bindRenderbuffer(gl.RENDERBUFFER,buffer); gl.renderbufferStorageMultisample(gl.RENDERBUFFER,count,format,width,height);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,buffer);
        }
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('当前浏览器不支持所需 HDR 多重采样缓冲。');
      } else {
        const buffer = gl.createRenderbuffer(); resources.renderbuffers.push(buffer);
        gl.bindRenderbuffer(gl.RENDERBUFFER,buffer); gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,width,height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,buffer);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,resources.drawFramebuffer);
    gl.viewport(0,0,width,height); gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    return resources;
  }
  deleteTargets() {
    const gl = this.gl;
    for (const target of this.targets) {
      gl.deleteTexture(target.texture); gl.deleteFramebuffer(target.framebuffer);
      if (target.drawFramebuffer !== target.framebuffer) gl.deleteFramebuffer(target.drawFramebuffer);
      target.renderbuffers.forEach(buffer => gl.deleteRenderbuffer(buffer));
    }
    this.targets = [];
  }
  resize(width,height) {
    width = Math.max(4,Math.floor(width)); height = Math.max(4,Math.floor(height));
    if (width === this.width && height === this.height) return false;
    this.width = width; this.height = height;
    this.deleteTargets();
    if (this.id === '004') { this.a = this.target(width,height,{half:true,repeat:true}); this.b = this.target(width,height,{half:true,repeat:true}); }
    if (this.id === '008') this.a = this.target(width,height);
    if (this.id === '009') this.a = this.target(width,height,{half:true,depth:true,samples:4});
    this.reset(); return true;
  }
  reset() {
    this.frame = 0;
    const gl = this.gl;
    for (const target of this.targets) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,target.drawFramebuffer); gl.viewport(0,0,target.width,target.height);
      gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  }
  setUniforms(program, values) {
    const gl = this.gl;
    let uniforms = this.uniforms.get(program);
    if (!uniforms) {
      uniforms = new Map();
      for (let i = 0; i < gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS); i++) {
        const uniform = gl.getActiveUniform(program,i);
        const name = uniform.name.replace(/\[0\]$/,'');
        uniforms.set(name,{type:uniform.type,size:uniform.size,location:gl.getUniformLocation(program,uniform.name)});
      }
      this.uniforms.set(program,uniforms);
    }
    for (const [name,value] of Object.entries(values)) {
      const uniform = uniforms.get(name); if (!uniform || uniform.location === null || value === undefined) continue;
      const location = uniform.location;
      switch (uniform.type) {
        case gl.FLOAT: if (uniform.size > 1) gl.uniform1fv(location,value); else gl.uniform1f(location,Number(value)); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(location,value.slice(0,2*uniform.size)); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(location,value.slice(0,3*uniform.size)); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(location,value.slice(0,4*uniform.size)); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(location,false,value); break;
        default: gl.uniform1i(location,Number(value));
      }
    }
  }
  quad(program, values, channels = [], target = null) {
    abort(this.signal);
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER,target?.drawFramebuffer || target?.framebuffer || null);
    gl.viewport(0,0,target?.width || this.width,target?.height || this.height);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true,true,true,true); gl.depthMask(true); gl.bindVertexArray(this.vao); gl.useProgram(program);
    const uniforms = {...values};
    channels.forEach((channel,index) => {
      if (!channel) return;
      gl.activeTexture(gl.TEXTURE0+index); gl.bindTexture(channel.target,channel.texture);
      uniforms[`iChannel${index}`] = index;
    });
    this.setUniforms(program,uniforms);
    gl.drawArrays(gl.TRIANGLES,0,3);
  }
  draw(time, delta, mouse, controls = {}) {
    if (this._disposed || !this.width) return;
    const gl = this.gl;
    const values = {iTime:time,uTime:time+(['002','003'].includes(this.id) ? 1 : 0),iTimeDelta:delta,iFrame:this.frame,
      iResolution:[this.width,this.height,1],uResolution:[this.width,this.height],iMouse:this.id === '007' ? [mouse.dragX*this.width,0,0,0] : mouse.pixel,uMouse:mouse.normalized,uMouseX:mouse.dragX};
    if (this.id === '004') {
      this.quad(this.bufferA,values,[this.noise],this.a); this.quad(this.bufferB,values,[this.a],this.b);
      this.quad(this.image,values,[this.a,this.b]);
    } else if (this.id === '008') {
      Object.assign(values,specialUniforms('008',{controls}));
      this.quad(this.bufferA,values,[],this.a); this.quad(this.image,values,[this.a]);
    } else if (this.id === '009') {
      Object.assign(values,{uSunlight:controls.sunlight});
      this.quad(this.bufferA,values,[],this.a);
      this.scene.render({width:this.width,height:this.height,time,sunlight:controls.sunlight,haze:controls.haze,flowers:controls.flowers,wind:controls.wind});
      if (this.a.drawFramebuffer !== this.a.framebuffer) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER,this.a.drawFramebuffer); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,this.a.framebuffer);
        gl.blitFramebuffer(0,0,this.width,this.height,0,0,this.width,this.height,gl.COLOR_BUFFER_BIT,gl.NEAREST);
      }
      this.quad(this.image,values,[this.a]);
    } else this.quad(this.image,values,this.channels);
    this.frame++;
  }
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    const gl = this.gl;
    // 删除前先解绑，避免下一页保存/恢复到上一页已被延迟删除的 GL 句柄。
    gl.useProgram(null); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    for (let unit = 0; unit < 4; unit++) {
      gl.activeTexture(gl.TEXTURE0+unit);
      for (const target of [gl.TEXTURE_2D,gl.TEXTURE_3D,gl.TEXTURE_CUBE_MAP]) gl.bindTexture(target,null);
    }
    gl.activeTexture(gl.TEXTURE0);
    this.deleteTargets(); this.programs.forEach(program => gl.deleteProgram(program));
    if (this.noise) gl.deleteTexture(this.noise.texture);
    this.mountain?.dispose(); this.scene?.dispose(); gl.deleteVertexArray(this.vao);
  }
}
