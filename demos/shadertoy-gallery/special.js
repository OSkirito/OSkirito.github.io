// 原始 007 的三种程序纹理在启动时生成一次；原始 008 使用普通双阶段渲染路径。
const TERRAIN_SIZE = 512;
const CUBE_SIZE = 1024;
const VOLUME_SIZE = 128;

function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException('已取消当前示例的预计算。', 'AbortError');
}

function yieldToBrowser() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

// 每批 GPU 操作结束即恢复状态，异步让出执行权时不会把临时 FBO 或纹理绑定留给其他页面。
function withGLState(gl, operation) {
  if (gl.isContextLost()) throw new Error('WebGL 上下文已丢失，请重新加载画廊。');
  const state = {
    draw: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
    read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    viewport: gl.getParameter(gl.VIEWPORT),
    program: gl.getParameter(gl.CURRENT_PROGRAM),
    vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
    activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE),
    colorMask: gl.getParameter(gl.COLOR_WRITEMASK),
    flags: [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.RASTERIZER_DISCARD]
      .map(capability => [capability, gl.isEnabled(capability)]),
  };
  gl.activeTexture(gl.TEXTURE0);
  state.texture2D = gl.getParameter(gl.TEXTURE_BINDING_2D);
  state.textureCube = gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP);
  state.texture3D = gl.getParameter(gl.TEXTURE_BINDING_3D);
  try {
    return operation();
  } finally {
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, state.draw);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, state.read);
    gl.viewport(...state.viewport);
    gl.useProgram(state.program);
    gl.bindVertexArray(state.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.texture2D);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, state.textureCube);
    gl.bindTexture(gl.TEXTURE_3D, state.texture3D);
    gl.activeTexture(state.activeTexture);
    gl.colorMask(...state.colorMask);
    for (const [capability, enabled] of state.flags) {
      if (enabled) gl.enable(capability);
      else gl.disable(capability);
    }
  }
}

function uniformInt(gl, program, name, value) {
  const location = gl.getUniformLocation(program, name);
  if (location !== null) gl.uniform1i(location, value);
}

function uniformFloat(gl, program, name, value) {
  const location = gl.getUniformLocation(program, name);
  if (location !== null) gl.uniform1f(location, value);
}

/**
 * loadShader 从 007 目录读取原始 GLSL，createProgram 负责公共顶点阶段和 WebGL2 方言转换。
 * 返回值的 channels 与原生 iChannel 编号一致，调用方结束使用后调用 dispose 释放常驻纹理。
 */
export async function bakeMountainTextures(gl, {
  loadShader,
  createProgram,
  signal,
  onProgress = () => {},
}) {
  checkAbort(signal);
  if (!gl.getExtension('EXT_color_buffer_float')) {
    throw new Error('示例 007 需要 EXT_color_buffer_float 以保存有正负值的地形导数。');
  }
  if (!gl.getExtension('OES_texture_float_linear')) {
    throw new Error('示例 007 需要 OES_texture_float_linear 以线性采样原始 R32F 云体积。');
  }
  const names = ['Common.glsl', 'BufferA.glsl', 'CubeA.glsl', 'VolumeA.glsl'];
  const sources = await Promise.all(names.map(name => loadShader(name)));
  checkAbort(signal);
  const textures = [];
  const programs = [];
  let framebuffer;
  let vao;
  let succeeded = false;
  let disposed = false;
  let completed = 0;
  const total = 1 + 6 + VOLUME_SIZE;
  const progress = stage => onProgress({ stage, completed, total });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const record of textures) gl.deleteTexture(record.texture);
  };

  const allocate = (target, internalFormat, width, height, depth, filter, wrap) => {
    const texture = gl.createTexture();
    if (!texture) throw new Error('无法创建 007 程序纹理。');
    const record = { texture, target, width, height, depth };
    textures.push(record);
    withGLState(gl, () => {
      gl.bindTexture(target, texture);
      if (target === gl.TEXTURE_3D) gl.texStorage3D(target, 1, internalFormat, width, height, depth);
      else gl.texStorage2D(target, 1, internalFormat, width, height);
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
      if (target !== gl.TEXTURE_2D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, wrap);
      gl.texParameteri(target, gl.TEXTURE_BASE_LEVEL, 0);
      gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, 0);
    });
    return record;
  };

  const draw = (record, program, faceOrLayer = 0) => {
    checkAbort(signal);
    withGLState(gl, () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      if (record.target === gl.TEXTURE_3D) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, record.texture, 0, faceOrLayer);
      } else {
        const face = record.target === gl.TEXTURE_CUBE_MAP
          ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + faceOrLayer : gl.TEXTURE_2D;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, face, record.texture, 0);
      }
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('007 浮点纹理帧缓冲不完整，当前设备无法生成该阶段。');
      }
      gl.viewport(0, 0, record.width, record.height);
      gl.bindVertexArray(vao);
      gl.useProgram(program);
      for (const capability of [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.RASTERIZER_DISCARD]) {
        gl.disable(capability);
      }
      gl.colorMask(true, true, true, true);
      // 三种源数据在 iFrame 0、1 相同，原生程序同样只在启动时以第 0 帧预计算。
      uniformInt(gl, program, 'iFrame', 0);
      uniformInt(gl, program, 'uFace', faceOrLayer);
      uniformInt(gl, program, 'uLayer', faceOrLayer);
      uniformFloat(gl, program, 'uCubeSize', CUBE_SIZE);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    completed++;
  };

  try {
    // Common 的整数哈希和 Perlin 噪声参与三个阶段，完全沿用各原始文件的计算公式。
    for (let index = 1; index < sources.length; index++) {
      const program = createProgram(`${sources[0]}\n${sources[index]}`, `007 / ${names[index]}`);
      if (!program) throw new Error(`无法创建 007 的 ${names[index]} 程序。`);
      programs.push(program);
    }
    framebuffer = gl.createFramebuffer();
    vao = gl.createVertexArray();
    if (!framebuffer || !vao) throw new Error('无法创建 007 预计算资源。');

    // RGBA 中包含导数差分，必须保留浮点与负值；纹理坐标的 511 位掩码要求固定 512 尺寸。
    const terrain = allocate(gl.TEXTURE_2D, gl.RGBA32F, TERRAIN_SIZE, TERRAIN_SIZE, 1,
      gl.NEAREST, gl.CLAMP_TO_EDGE);
    progress('地形导数');
    draw(terrain, programs[0]);
    progress('地形导数');
    await yieldToBrowser();
    checkAbort(signal);

    // 原始 CubeA 已包含六面的 OpenGL 朝向转换，逐面渲染即可与 Image 的 samplerCube 对齐。
    const cube = allocate(gl.TEXTURE_CUBE_MAP, gl.R16F, CUBE_SIZE, CUBE_SIZE, 6,
      gl.LINEAR, gl.CLAMP_TO_EDGE);
    for (let face = 0; face < 6; face++) {
      draw(cube, programs[1], face);
      progress('岩石立方体');
      await yieldToBrowser();
    }
    checkAbort(signal);

    // 原始体积围绕坐标 64 构造云团，保留 128 层及每层中心坐标，避免改变密度分布。
    const volume = allocate(gl.TEXTURE_3D, gl.R32F, VOLUME_SIZE, VOLUME_SIZE, VOLUME_SIZE,
      gl.LINEAR, gl.REPEAT);
    for (let layer = 0; layer < VOLUME_SIZE; layer++) {
      draw(volume, programs[2], layer);
      progress('云体积');
      if ((layer + 1) % 8 === 0) await yieldToBrowser();
    }
    checkAbort(signal);
    succeeded = true;
    return { channels: [null, volume, terrain, cube], dispose };
  } finally {
    // 临时程序与附件对象在预计算后即可释放，常驻的三张纹理由返回值统一管理。
    for (const program of programs) gl.deleteProgram(program);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    if (vao) gl.deleteVertexArray(vao);
    if (!succeeded) dispose();
  }
}

function numberInRange(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

// 这些 uniform 对应原生面板参数。公共运行器仍负责 iTime、iResolution 和通道。
export function specialUniforms(id, { controls = {} } = {}) {
  const number = Number(id);
  if (number === 8) {
    return {
      uSunElevation: numberInRange(controls.sunElevation, 8.5, 4, 18),
      uTraffic: controls.traffic === undefined ? true : Boolean(controls.traffic),
      uPedestrians: controls.pedestrians === undefined ? true : Boolean(controls.pedestrians),
      uCameraDrift: controls.drift === undefined ? true : Boolean(controls.drift),
    };
  }
  return {};
}
