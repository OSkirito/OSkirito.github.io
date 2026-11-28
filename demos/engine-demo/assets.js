import * as THREE from './vendor/three.module.js';
import { OBJLoader } from './vendor/addons/loaders/OBJLoader.js';
import { MTLLoader } from './vendor/addons/loaders/MTLLoader.js';
import { FBXLoader } from './vendor/addons/loaders/FBXLoader.js';
import { TGALoader } from './vendor/addons/loaders/TGALoader.js';
import { DDSLoader } from './vendor/addons/loaders/DDSLoader.js';

const MAX_MODEL_BYTES = 128 * 1024 * 1024;
const MAX_TEXTURE_BYTES = 64 * 1024 * 1024;
const MAX_BATCH_BYTES = 256 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const MAX_IMAGE_SIDE = 4096;
const MAX_VERTICES = 5_000_000;
const VIRTUAL_ROOT = 'local-file:///';
const FALLBACK_IMAGE = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><path fill="white" d="M0 0h1v1H0z"/></svg>',
);

function extension(name) {
  return name.split('.').pop().toLowerCase();
}

// 浏览器目录选择提供 webkitRelativePath，普通多选则退回文件名匹配。
function filePath(file) {
  return file.webkitRelativePath || file.name;
}

function normalizedPath(value) {
  let path = String(value).replace(/\\/g, '/');
  try { path = decodeURIComponent(path); } catch { /* 保留无法解码的原始文件名。 */ }
  path = path.replace(/^(?:local-file|file):\/\/\//i, '');
  const parts = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/').toLowerCase();
}

function directory(path) {
  const slash = path.replace(/\\/g, '/').lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash + 1);
}

function checkFile(file, maxBytes, label) {
  if (!file || typeof file.arrayBuffer !== 'function' || typeof file.name !== 'string' ||
      !Number.isFinite(file.size) || file.size < 1 || file.size > maxBytes) {
    throw new Error(`${label}为空或超过 ${Math.round(maxBytes / 1024 / 1024)} MiB 限制。`);
  }
}

function textureLoader(manager, suffix) {
  if (suffix === 'tga') return new TGALoader(manager);
  if (suffix === 'dds') return new DDSLoader(manager);
  return new THREE.TextureLoader(manager);
}

// 普通图片缩小后保留解码后的 Canvas。压缩 DDS 无法在 CPU 画布中重采样，超限时明确拒绝。
function constrainTexture(texture) {
  const image = texture.image;
  const width = image?.width || image?.naturalWidth;
  const height = image?.height || image?.naturalHeight;
  if (!width || !height) throw new Error('图片未成功解码。');
  if (width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE && width * height <= MAX_IMAGE_PIXELS) return;
  if (texture.isCompressedTexture || texture.isDataTexture) {
    throw new Error('TGA / DDS 贴图尺寸超过 4096 像素限制。');
  }
  const ratio = Math.min(MAX_IMAGE_SIDE / width, MAX_IMAGE_SIDE / height,
    Math.sqrt(MAX_IMAGE_PIXELS / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width * ratio));
  canvas.height = Math.max(1, Math.floor(height * ratio));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建贴图缩放画布。');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  texture.image = canvas;
  texture.needsUpdate = true;
}

// 支持 PBR 面板单独加载普通图片、TGA 或 DDS，完成解码后才释放临时文件 URL。
export async function loadTextureFile(file, { colorSpace = THREE.SRGBColorSpace } = {}) {
  checkFile(file, MAX_TEXTURE_BYTES, '贴图');
  if (!/^(png|jpe?g|webp|bmp|gif|avif|tga|dds)$/.test(extension(file.name))) {
    throw new Error('请选择 PNG、JPEG、WebP、BMP、GIF、AVIF、TGA 或 DDS 贴图。');
  }
  const url = URL.createObjectURL(file);
  let texture;
  try {
    const loader = textureLoader(new THREE.LoadingManager(), extension(file.name));
    texture = await loader.loadAsync(url);
    constrainTexture(texture);
    texture.colorSpace = colorSpace;
    texture.name = file.name;
    texture.userData.sourceFile = filePath(file);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.needsUpdate = true;
    return texture;
  } catch (error) {
    texture?.dispose();
    throw new Error(`贴图 ${file.name} 加载失败：${error.message || error}`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 只在用户本次提供的文件中查找依赖。缺失或远程纹理用本地占位图结束请求，并记录提示。
function localFiles(files, warnings) {
  const paths = new Map();
  const names = new Map();
  const objectURLs = new Map();
  const embeddedURLs = new Set();
  const warn = message => warnings.add(message);
  for (const file of files) {
    const path = normalizedPath(filePath(file));
    const name = normalizedPath(file.name);
    if (!paths.has(path)) paths.set(path, []);
    if (!names.has(name)) names.set(name, []);
    paths.get(path).push(file);
    names.get(name).push(file);
  }
  const resolve = (reference, base = '') => {
    const raw = String(reference).replace(/^['"]|['"]$/g, '');
    const direct = normalizedPath(raw);
    const relative = normalizedPath(base + raw);
    const exact = paths.get(relative) || paths.get(direct);
    if (exact?.length === 1) return exact[0];
    const basename = direct.split('/').pop();
    const candidates = names.get(basename) || names.get(basename.replace(/[?#].*$/, ''));
    if (candidates?.length === 1) return candidates[0];
    if (candidates?.length > 1 || exact?.length > 1) warn(`依赖文件重名，无法确定路径：${reference}`);
    return null;
  };
  const manager = new THREE.LoadingManager();
  const dependencyLoader = Loader => {
    const loader = new Loader(manager);
    const load = loader.load.bind(loader);
    loader.load = (url, onLoad, onProgress, onError) => {
      if (!/^(data:|blob:)/.test(url)) {
        const file = resolve((loader.path || '') + url);
        if (!file || file.size > MAX_TEXTURE_BYTES) {
          warn(`未提供有效贴图，使用材质参数：${url}`);
          const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
          texture.userData.missingLocalFile = true;
          if (onLoad) queueMicrotask(() => onLoad(texture));
          return texture;
        }
      }
      return load(url, onLoad, onProgress, onError);
    };
    return loader;
  };
  // TGA / DDS 的二进制解码器不接受普通占位图片，缺失依赖在解码之前转换为空通道。
  manager.addHandler(/\.tga(?:[?#].*)?$/i, dependencyLoader(TGALoader));
  manager.addHandler(/\.dds(?:[?#].*)?$/i, dependencyLoader(DDSLoader));
  manager.setURLModifier(url => {
    if (url.startsWith('data:')) {
      if (/^data:image\/(png|jpe?g|webp|bmp|gif|avif|tga|dds)[;,]/i.test(url)) return url;
      warn('已跳过不支持的内嵌图片格式。');
      return FALLBACK_IMAGE;
    }
    if (url.startsWith('blob:')) {
      // FBXLoader 为文件内部嵌入的图片生成 Blob，也要等待其解码完成后释放。
      embeddedURLs.add(url);
      return url;
    }
    const file = resolve(url);
    if (!file) {
      warn(`未提供贴图，使用材质参数：${url.replace(VIRTUAL_ROOT, '')}`);
      return FALLBACK_IMAGE;
    }
    if (file.size > MAX_TEXTURE_BYTES || !/^(png|jpe?g|webp|bmp|gif|avif|tga|dds)$/.test(extension(file.name))) {
      warn(`贴图格式或尺寸不受支持，已跳过：${file.name}`);
      return FALLBACK_IMAGE;
    }
    if (!objectURLs.has(file)) objectURLs.set(file, URL.createObjectURL(file));
    return objectURLs.get(file);
  });
  manager.onError = url => warn(`贴图解码失败，使用材质参数：${url}`);
  let complete;
  const done = new Promise(resolveDone => { complete = resolveDone; });
  manager.onLoad = complete;
  // 占位计数让整个解析过程共享一次完成事件，避免第一张图片先完成时提前释放其余 URL。
  const parseToken = 'model-parse';
  manager.itemStart(parseToken);
  return {
    manager,
    resolve,
    async finish() {
      manager.itemEnd(parseToken);
      await done;
      for (const url of objectURLs.values()) URL.revokeObjectURL(url);
      for (const url of embeddedURLs) URL.revokeObjectURL(url);
    },
  };
}

async function parseOBJ(file, context, warnings) {
  const text = await file.text();
  const base = directory(filePath(file));
  const creators = [];
  const seen = new Set();
  const libraries = [...text.matchAll(/^\s*mtllib\s+(.+)$/gm)].map(match => match[1].trim());
  if (!libraries.length) {
    const sibling = context.resolve(file.name.replace(/\.obj$/i, '.mtl'), base);
    if (sibling) libraries.push(file.name.replace(/\.obj$/i, '.mtl'));
  }
  for (const library of libraries) {
    // 先按完整文件名解析，支持带空格的 MTL 名称，再兼容同一行列出多个库。
    const whole = context.resolve(library, base);
    const references = whole ? [library] : library.split(/\s+/);
    for (const reference of references) {
      const materialFile = context.resolve(reference, base);
      if (!materialFile) {
        warnings.add(`未提供 MTL：${reference}`);
        continue;
      }
      if (seen.has(materialFile)) continue;
      checkFile(materialFile, MAX_TEXTURE_BYTES, 'MTL');
      seen.add(materialFile);
      const creator = new MTLLoader(context.manager).parse(await materialFile.text(),
        VIRTUAL_ROOT + directory(filePath(materialFile)));
      creators.push(creator);
    }
  }
  const loader = new OBJLoader(context.manager);
  if (creators.length) {
    loader.setMaterials({
      create(name) {
        const creator = creators.find(materials => Object.hasOwn(materials.materialsInfo, name));
        return creator?.create(name);
      },
    });
  }
  return loader.parse(text);
}

function materialTextures(material) {
  return Object.values(material).filter(value => value?.isTexture);
}

// 旧模型的 Phong / Lambert 材质转换成可由同一个 PBR 面板编辑的 Standard 材质。
function standardMaterials(model, warnings) {
  const converted = new Map();
  const convert = material => {
    if (converted.has(material)) return converted.get(material);
    for (const key of Object.keys(material)) {
      const texture = material[key];
      if (!texture?.isTexture) continue;
      try {
        if (texture.userData.missingLocalFile || texture.image?.src === FALLBACK_IMAGE) {
          throw new Error('未提供图片文件');
        }
        constrainTexture(texture);
      } catch (error) {
        warnings.add(`贴图 ${texture.name || key} 已跳过：${error.message}`);
        material[key] = null;
        texture.dispose();
      }
    }
    if (material.isMeshStandardMaterial) {
      converted.set(material, material);
      return material;
    }
    const pbr = new THREE.MeshStandardMaterial({
      name: material.name || '导入材质',
      color: material.color?.clone() || new THREE.Color(0.75, 0.75, 0.75),
      roughness: Number.isFinite(material.shininess)
        ? THREE.MathUtils.clamp(Math.sqrt(2 / (Math.max(0, material.shininess) + 2)), 0.05, 1) : 0.6,
      metalness: 0,
      map: material.map || null,
      normalMap: material.normalMap || null,
      bumpMap: material.bumpMap || null,
      bumpScale: material.bumpScale ?? 1,
      aoMap: material.aoMap || null,
      alphaMap: material.alphaMap || null,
      emissive: material.emissive?.clone() || new THREE.Color(0, 0, 0),
      emissiveMap: material.emissiveMap || null,
      emissiveIntensity: material.emissiveIntensity ?? 1,
      transparent: material.transparent,
      opacity: material.opacity,
      alphaTest: material.alphaTest,
      side: material.side,
      vertexColors: material.vertexColors,
      flatShading: material.flatShading || false,
      depthWrite: material.depthWrite,
    });
    if (material.normalScale) pbr.normalScale.copy(material.normalScale);
    converted.set(material, pbr);
    material.dispose();
    return pbr;
  };
  model.traverse(object => {
    if (!object.isMesh) return;
    object.material = Array.isArray(object.material)
      ? object.material.map(convert) : convert(object.material);
  });
}

function normalizeModel(model, file, warnings) {
  const excluded = [];
  let vertices = 0;
  model.traverse(object => {
    if (object.isLight || object.isCamera) excluded.push(object);
    if (object.isMesh) vertices += object.geometry?.attributes.position?.count || 0;
  });
  if (!vertices || vertices > MAX_VERTICES) throw new Error('模型为空或超过 500 万顶点限制。');
  for (const object of excluded) object.removeFromParent();
  const animationCount = model.animations?.length || 0;
  if (animationCount) warnings.add(`已保留静态姿态，源动画 ${animationCount} 段由编辑器 K 帧替代。`);
  model.animations = [];
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model);
  const size = bounds.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite) ||
      !Number.isFinite(longest) || longest < 1e-8) throw new Error('模型包围盒无效。');
  standardMaterials(model, warnings);
  const center = bounds.getCenter(new THREE.Vector3());
  const scale = 2.4 / longest;
  const normalized = new THREE.Group();
  normalized.name = '导入尺寸适配';
  normalized.scale.setScalar(scale);
  normalized.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  normalized.add(model);
  const group = new THREE.Group();
  group.name = file.name.replace(/\.[^.]+$/, '') || '导入模型';
  group.userData.sourceFile = filePath(file);
  group.userData.importWarnings = [...warnings];
  group.userData.sourceAnimationCount = animationCount;
  group.add(normalized);
  group.updateMatrixWorld(true);
  return group;
}

// 导入事务失败时释放本次生成的资源，避免已完成的前几个模型遗留在内存中。
export function disposeImportedModel(model) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  model.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material) continue;
      materials.add(material);
      for (const texture of materialTextures(material)) textures.add(texture);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
}

export async function loadModelFiles(fileList) {
  const files = [...fileList];
  if (!files.length || files.length > 512 ||
      files.reduce((bytes, file) => bytes + file.size, 0) > MAX_BATCH_BYTES) {
    throw new Error('请选择不超过 512 个文件、合计不超过 256 MiB 的模型和贴图。');
  }
  const models = files.filter(file => /\.(obj|fbx)$/i.test(file.name));
  if (!models.length) throw new Error('请选择 OBJ 或 FBX，并同时选择相关 MTL 与贴图。');
  for (const file of models) checkFile(file, MAX_MODEL_BYTES, '模型');
  const groups = [];
  try {
    // FBXLoader 内部使用模块级解析状态，多个模型按顺序解析，依赖图片则由管理器并发加载。
    for (const file of models) {
      const warnings = new Set();
      const context = localFiles(files, warnings);
      let model;
      try {
        model = extension(file.name) === 'obj'
          ? await parseOBJ(file, context, warnings)
          : new FBXLoader(context.manager).parse(await file.arrayBuffer(), VIRTUAL_ROOT + directory(filePath(file)));
      } finally {
        // 包括解析异常路径，也必须等待已发出的图片请求结束才撤销 Blob URL。
        await context.finish();
      }
      try {
        groups.push(normalizeModel(model, file, warnings));
      } catch (error) {
        disposeImportedModel(model);
        throw error;
      }
    }
    return groups;
  } catch (error) {
    for (const group of groups) disposeImportedModel(group);
    throw new Error(`模型导入失败：${error.message || error}`);
  }
}
