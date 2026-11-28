import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/addons/controls/OrbitControls.js';
import { TransformControls } from './vendor/addons/controls/TransformControls.js';
import { RGBELoader } from './vendor/addons/loaders/RGBELoader.js';
import { EffectComposer } from './vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/addons/postprocessing/RenderPass.js';
import { OutlinePass } from './vendor/addons/postprocessing/OutlinePass.js';
import { OutputPass } from './vendor/addons/postprocessing/OutputPass.js';
import { Pass } from './vendor/addons/postprocessing/Pass.js';
import { clone as cloneSkeleton } from './vendor/addons/utils/SkeletonUtils.js';
import { loadTextureFile } from './assets.js';

export const RENDER_LAYERS = [
    { value: 'final', label: '最终渲染', description: 'Three.js 金属度 PBR、直接光与 PMREM 环境光合成' },
    { value: 'baseColor', label: '基础色', description: '实际材质基础色与基础色贴图，包含表面 shader 的结果' },
    { value: 'normal', label: '世界法线', description: '包含法线贴图的世界空间法线' },
    { value: 'metallic', label: '金属度', description: '实际进入 PBR 计算的金属度' },
    { value: 'roughness', label: '粗糙度', description: '实际进入 PBR 计算的粗糙度' },
    { value: 'ao', label: '材质 AO', description: 'AO 贴图与材质 AO 系数' },
    { value: 'depth', label: '线性深度', description: '按检查范围显示的摄像机深度，近处为白色' },
    { value: 'wireframe', label: '线框', description: '实心深度预处理后的可见三角形边线' },
    { value: 'hdr', label: 'HDR 亮度', description: '色调映射前的线性亮度对数伪彩色' },
    { value: 'diffuse', label: '直接漫反射', description: '实际 PBR 计算的直接漫反射贡献' },
    { value: 'specular', label: '直接高光', description: '实际 PBR 计算的直接镜面贡献' },
    { value: 'ambient', label: '环境贡献', description: '半球光与 PMREM 间接漫反射、间接高光' },
    { value: 'position', label: '世界位置', description: '世界 XYZ 映射到颜色，显示范围约为 ±8' },
];

const SLOT_PROPERTIES = {
    baseColor: 'map', normal: 'normalMap', metallic: 'metalnessMap', roughness: 'roughnessMap', ao: 'aoMap',
};
const DATA_LAYERS = new Set(['baseColor', 'normal', 'metallic', 'roughness', 'ao', 'depth', 'wireframe', 'hdr', 'position']);
const clamp = THREE.MathUtils.clamp;
const radians = THREE.MathUtils.degToRad;
const degrees = THREE.MathUtils.radToDeg;
const vector = (value, fallback = [0, 0, 0]) => new THREE.Vector3().fromArray(value || fallback);
const materialsOf = mesh => Array.isArray(mesh.material) ? mesh.material : [mesh.material];
const colorString = color => `#${color.getHexString(THREE.SRGBColorSpace)}`;

// 检查视图直接读取 Three.js PBR 的中间变量，保留 alphaTest、法线贴图与真实光照贡献。
const INSPECTION_DECLARATIONS = `
uniform int uEngineLayer;
uniform float uEngineAO, uEngineNear, uEngineFar, uEngineDepthRange, uEngineTime, uEngineWirePhase;
varying vec2 vEngineUV;
varying vec3 vEngineWorldPosition;
vec3 engineDisplayToLinear(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, step(c, vec3(0.04045)));
}
`;
const INSPECTION_OUTPUT = `
if (uEngineLayer == 1) outgoingLight = diffuseColor.rgb;
else if (uEngineLayer == 2) outgoingLight = engineDisplayToLinear(inverseTransformDirection(normal, viewMatrix) * 0.5 + 0.5);
else if (uEngineLayer == 3) outgoingLight = engineDisplayToLinear(vec3(metalnessFactor));
else if (uEngineLayer == 4) outgoingLight = engineDisplayToLinear(vec3(roughnessFactor));
else if (uEngineLayer == 5) {
    float inspectionAO = uEngineAO;
    #ifdef USE_AOMAP
        inspectionAO *= (texture2D(aoMap, vAoMapUv).r - 1.0) * aoMapIntensity + 1.0;
    #endif
    outgoingLight = engineDisplayToLinear(vec3(inspectionAO));
} else if (uEngineLayer == 6) {
    float z = gl_FragCoord.z * 2.0 - 1.0;
    float distance = 2.0 * uEngineNear * uEngineFar / (uEngineFar + uEngineNear - z * (uEngineFar - uEngineNear));
    outgoingLight = engineDisplayToLinear(vec3(1.0 - clamp(distance / uEngineDepthRange, 0.0, 1.0)));
} else if (uEngineLayer == 7) {
    outgoingLight = engineDisplayToLinear(mix(vec3(0.035, 0.049, 0.067), vec3(0.55, 0.84, 1.0), uEngineWirePhase));
} else if (uEngineLayer == 8) {
    float luminance = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
    float heat = clamp((log2(max(luminance, 0.001)) + 8.0) / 12.0, 0.0, 1.0);
    vec3 heatColor = mix(vec3(0.07, 0.10, 0.52), vec3(0.10, 0.84, 0.80), min(heat * 2.0, 1.0));
    outgoingLight = engineDisplayToLinear(mix(heatColor, vec3(1.0, 0.31, 0.07), max(heat * 2.0 - 1.0, 0.0)));
} else if (uEngineLayer == 9) outgoingLight = reflectedLight.directDiffuse;
else if (uEngineLayer == 10) outgoingLight = reflectedLight.directSpecular;
else if (uEngineLayer == 11) outgoingLight = reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular;
else if (uEngineLayer == 12) outgoingLight = engineDisplayToLinear(vEngineWorldPosition / 16.0 + 0.5);
`;

// 先由 RenderPass 写入完整深度，再以相同深度测试叠加线框，避免背面边线穿透表面。
class WireOverlayPass extends Pass {
    constructor(engine) {
        super();
        this.engine = engine;
        this.needsSwap = false;
        this.enabled = false;
    }

    render(renderer, writeBuffer, readBuffer) {
        const engine = this.engine;
        const previousBackground = engine.scene.background;
        const previousClear = renderer.autoClear;
        const previousMaterials = [];
        const unique = new Set();
        engine.objects.forEach(object => object.traverse(child => {
            if (!child.isMesh) return;
            for (const material of materialsOf(child)) {
                if (unique.has(material)) continue;
                unique.add(material);
                previousMaterials.push([material, material.wireframe, material.depthWrite]);
                material.wireframe = true;
                material.depthWrite = false;
            }
        }));
        try {
            engine._wirePhase.value = 1;
            engine.scene.background = null;
            renderer.autoClear = false;
            renderer.setRenderTarget(readBuffer);
            renderer.render(engine.scene, engine.camera);
        } finally {
            engine._wirePhase.value = 0;
            engine.scene.background = previousBackground;
            renderer.autoClear = previousClear;
            previousMaterials.forEach(([material, wireframe, depthWrite]) => {
                material.wireframe = wireframe;
                material.depthWrite = depthWrite;
            });
        }
    }
}

export class Engine extends EventTarget {
    constructor(canvas) {
        super();
        this.canvas = canvas;
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1;
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.info.autoReset = false;
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color('#182331');
        this.camera = new THREE.PerspectiveCamera(45, 1, 0.025, 160);
        this.camera.position.set(3.1, 3.0, 6.0);
        this.controls = new OrbitControls(this.camera, canvas);
        this.controls.target.set(0, 1, 0);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.09;
        this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
        this.controls.minDistance = 0.08;
        this.controls.maxDistance = 100000;

        this.objects = new Map();
        this.materials = new Map();
        this.lights = new Map();
        this.lightHelpers = new Map();
        this.selectedId = null;
        this.selectedPartIndex = 0;
        this.layer = 'final';
        this.layers = RENDER_LAYERS;
        this.background = '#182331';
        this.depthRange = 22;
        this.showLightHelpers = true;
        this.gizmo = { enabled: true, mode: 'translate' };
        this.sky = { enabled: false, visible: false, intensity: 1, rotation: 0, blur: 0 };
        this._environment = null;
        this._environments = new Set();
        this._ownedTextures = new Set();
        this._ownedGeometries = new Set();
        this._materialUniforms = new WeakMap();
        this._layerUniform = { value: 0 };
        this._timeUniform = { value: 0 };
        this._wirePhase = { value: 0 };
        this._nearUniform = { value: this.camera.near };
        this._farUniform = { value: this.camera.far };
        this._depthUniform = { value: this.depthRange };
        this._raycaster = new THREE.Raycaster();
        this._pointerStart = null;
        this._keys = new Set();
        this._lastRenderTime = performance.now();
        this._startTime = this._lastRenderTime;
        this._skySerial = 0;
        this._textureSerial = new Map();
        this._restoring = false;
        this._disposed = false;

        // 编辑辅助对象在独立场景最后绘制，不污染材质分层、轮廓遮罩或模型拾取。
        this.overlayScene = new THREE.Scene();
        this.transform = new TransformControls(this.camera, canvas);
        this.transform.setSize(0.9);
        this.transform.enabled = false;
        this.overlayScene.add(this.transform.getHelper());
        this.transform.addEventListener('dragging-changed', event => { this.controls.enabled = !event.value; });
        this.transform.addEventListener('mouseDown', () => {
            this._dragStart = { id: this.selectedId, transform: this.getTransform(this.selectedId), range: this.lights.get(this.selectedId)?.distance };
            this._emit('transformstart', { id: this.selectedId });
        });
        this.transform.addEventListener('objectChange', () => {
            const light = this.lights.get(this.selectedId);
            if (light && this.gizmo.mode === 'scale') {
                const factor = Math.max(light.scale.x, light.scale.y, light.scale.z);
                if (!light.isDirectionalLight) light.distance = clamp((this._dragStart?.range || 20) * factor, 0.1, 200);
                light.scale.setScalar(1);
            }
            const node = this.getObject(this.selectedId) || light;
            if (node && !light) node.scale.max(new THREE.Vector3(0.001, 0.001, 0.001));
            this._emit('change', { action: 'transform', id: this.selectedId });
        });
        this.transform.addEventListener('mouseUp', () => {
            this._emit('transformend', { id: this.selectedId, before: this._dragStart?.transform, after: this.getTransform(this.selectedId) });
            this._dragStart = null;
        });

        this.hemisphere = new THREE.HemisphereLight('#bcd4ff', '#534337', 0.45);
        this.scene.add(this.hemisphere);
        this.composer = new EffectComposer(this.renderer);
        this.renderPass = new RenderPass(this.scene, this.camera);
        this.wirePass = new WireOverlayPass(this);
        this.outline = new OutlinePass(new THREE.Vector2(1, 1), this.scene, this.camera);
        this.outline.visibleEdgeColor.set('#ffb733');
        this.outline.hiddenEdgeColor.set(0x000000);
        this.outline.edgeStrength = 3;
        this.outline.edgeThickness = 1;
        this.outline.pulsePeriod = 0;
        this.outputPass = new OutputPass();
        [this.renderPass, this.wirePass, this.outline, this.outputPass].forEach(pass => this.composer.addPass(pass));
        this.pmrem = new THREE.PMREMGenerator(this.renderer);
        this.pmrem.compileEquirectangularShader();

        this._onPointerDown = event => {
            if (event.button === 0) this._pointerStart = { x: event.clientX, y: event.clientY, gizmo: Boolean(this.transform.axis) };
        };
        this._onPointerUp = event => {
            const start = this._pointerStart;
            this._pointerStart = null;
            if (event.button !== 0 || !start || start.gizmo || this.transform.dragging) return;
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
            const hit = this.getPick(event.clientX, event.clientY);
            this.select(hit?.id || null, hit?.partIndex || 0);
        };
        this._onKeyDown = event => {
            if (this._editableTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
            this._keys.add(event.code);
            if (event.code === 'KeyF' && !this.transform.dragging) { this.focus(this.selectedId); event.preventDefault(); }
        };
        this._onKeyUp = event => this._keys.delete(event.code);
        this._onBlur = () => this._keys.clear();
        this._onContext = event => event.preventDefault();
        canvas.addEventListener('pointerdown', this._onPointerDown);
        canvas.addEventListener('pointerup', this._onPointerUp);
        canvas.addEventListener('contextmenu', this._onContext);
        window.addEventListener('keydown', this._onKeyDown);
        window.addEventListener('keyup', this._onKeyUp);
        window.addEventListener('blur', this._onBlur);
        this._resizeObserver = new ResizeObserver(() => this.resize());
        this._resizeObserver.observe(canvas);
        this.resize();
    }

    _emit(type, detail = {}) {
        if (!this._restoring) this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    _editableTarget(target) {
        return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    }

    _prepareMaterial(material) {
        material.userData.engine ||= { ao: 1, shaderCode: '', maps: {} };
        const metadata = material.userData.engine;
        metadata.ao ??= 1;
        metadata.shaderCode ??= '';
        metadata.maps ||= {};
        const ao = { value: metadata.ao };
        this._materialUniforms.set(material, { ao });
        material.onBeforeCompile = shader => {
            Object.assign(shader.uniforms, {
                uEngineLayer: this._layerUniform, uEngineAO: ao, uEngineTime: this._timeUniform,
                uEngineNear: this._nearUniform, uEngineFar: this._farUniform,
                uEngineDepthRange: this._depthUniform, uEngineWirePhase: this._wirePhase,
            });
            shader.vertexShader = 'varying vec2 vEngineUV;\nvarying vec3 vEngineWorldPosition;\n' + shader.vertexShader;
            shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvEngineUV = uv;');
            shader.vertexShader = shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvEngineWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;');
            shader.fragmentShader = INSPECTION_DECLARATIONS + metadata.shaderCode + '\n' + shader.fragmentShader;
            // 独立金属度/粗糙度贴图沿用原生 Demo 的红通道约定，普通 PBR 颜色与法线通道保持原样。
            shader.fragmentShader = shader.fragmentShader.replace('#include <metalnessmap_fragment>', THREE.ShaderChunk.metalnessmap_fragment.replace('texelMetalness.b', 'texelMetalness.r'));
            shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', THREE.ShaderChunk.roughnessmap_fragment.replace('texelRoughness.g', 'texelRoughness.r'));
            if (metadata.shaderCode.trim()) {
                shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = max(userSurface(diffuseColor.rgb, vEngineUV, uEngineTime), vec3(0.0));');
            }
            shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= uEngineAO;\nreflectedLight.indirectSpecular *= uEngineAO;');
            shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', INSPECTION_OUTPUT + '\n#include <opaque_fragment>');
        };
        material.customProgramCacheKey = () => `web-engine-pbr-v1:${metadata.shaderCode}`;
        material.needsUpdate = true;
        return material;
    }

    _registerMaterial(source) {
        if (this.materials.has(source.uuid)) return source;
        let material = source;
        if (!material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial) {
            material = new THREE.MeshStandardMaterial({
                name: source.name || '导入材质', color: source.color || '#b8bdc8',
                map: source.map || null, normalMap: source.normalMap || null,
                transparent: source.transparent, opacity: source.opacity, alphaTest: source.alphaTest,
                side: source.side, roughness: 0.5,
            });
        }
        material.name ||= `材质 ${this.materials.size + 1}`;
        this._prepareMaterial(material);
        this.materials.set(material.uuid, material);
        for (const [slot, property] of Object.entries(SLOT_PROPERTIES)) {
            if (!material[property]) continue;
            this._ownedTextures.add(material[property]);
            material.userData.engine.maps[slot] ||= material[property].name || '导入贴图';
        }
        return material;
    }

    createMaterial(params = {}) {
        const material = new THREE.MeshStandardMaterial({ color: params.color || '#b8bdc8', metalness: params.metallic ?? params.metalness ?? 0, roughness: params.roughness ?? 0.45 });
        material.name = params.name || `材质 ${this.materials.size + 1}`;
        material.userData.engine = { ao: params.ao ?? 1, shaderCode: '', maps: {} };
        this._registerMaterial(material);
        this._emit('change', { action: 'createMaterial', id: material.uuid });
        return material.uuid;
    }

    getMaterial(id) { return this.materials.get(id) || null; }
    getObject(id) { return this.objects.get(id) || null; }
    getLight(id) { return this.lights.get(id) || null; }

    updateMaterial(id, patch = {}) {
        const material = this.getMaterial(id);
        if (!material) throw new Error('材质不存在。');
        if (patch.name !== undefined) material.name = String(patch.name).trim() || material.name;
        if (patch.color !== undefined) material.color.set(patch.color);
        if (patch.metallic !== undefined || patch.metalness !== undefined) material.metalness = clamp(Number(patch.metallic ?? patch.metalness), 0, 1);
        if (patch.roughness !== undefined) material.roughness = clamp(Number(patch.roughness), 0.045, 1);
        if (patch.ao !== undefined) {
            material.userData.engine.ao = clamp(Number(patch.ao), 0, 1);
            this._materialUniforms.get(material).ao.value = material.userData.engine.ao;
        }
        if (patch.maps) for (const [slot, texture] of Object.entries(patch.maps)) {
            const property = SLOT_PROPERTIES[slot];
            if (!property) continue;
            material[property] = texture || null;
            material.userData.engine.maps[slot] = texture?.name || '';
            if (texture) this._ownedTextures.add(texture);
            material.needsUpdate = true;
        }
        this._emit('change', { action: 'material', id });
    }

    async loadTexture(id, slot, file) {
        if (!SLOT_PROPERTIES[slot]) throw new Error('未知贴图槽位。');
        const material = this.getMaterial(id);
        if (!material) throw new Error('材质不存在。');
        const requestKey = `${id}:${slot}`;
        const serial = (this._textureSerial.get(requestKey) || 0) + 1;
        this._textureSerial.set(requestKey, serial);
        const texture = await loadTextureFile(file, { colorSpace: slot === 'baseColor' ? THREE.SRGBColorSpace : THREE.NoColorSpace });
        if (this._disposed || this.getMaterial(id) !== material || this._textureSerial.get(requestKey) !== serial) {
            texture.dispose();
            throw new Error('目标材质状态已改变，请重新加载贴图。');
        }
        texture.name = file.name;
        texture.colorSpace = slot === 'baseColor' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
        if (!material[SLOT_PROPERTIES[slot]] && slot === 'metallic') material.metalness = 1;
        if (!material[SLOT_PROPERTIES[slot]] && slot === 'roughness') material.roughness = 1;
        this.updateMaterial(id, { maps: { [slot]: texture } });
        return texture;
    }

    clearTexture(id, slot) { this.updateMaterial(id, { maps: { [slot]: null } }); }

    deleteMaterial(id) {
        const old = this.getMaterial(id);
        if (!old) return;
        this.materials.delete(id);
        if (!this.materials.size) this.createMaterial({ name: 'Neutral' });
        const fallback = this.materials.values().next().value;
        this._replaceMaterialReferences(old, fallback);
        old.dispose();
        this._emit('change', { action: 'deleteMaterial', id, fallbackId: fallback.uuid });
    }

    _replaceMaterialReferences(before, after) {
        this.objects.forEach(object => object.traverse(mesh => {
            if (!mesh.isMesh) return;
            if (Array.isArray(mesh.material)) mesh.material = mesh.material.map(material => material === before ? after : material);
            else if (mesh.material === before) mesh.material = after;
        }));
    }

    // 用户只改写基础色函数。候选材质在离屏目标实际编译，成功后才替换场景引用。
    applyShader(id, code) {
        const before = this.getMaterial(id);
        if (!before) throw new Error('材质不存在。');
        code = String(code || '');
        if (code.length > 24000 || /#version|void\s+main\s*\(/.test(code)) throw new Error('请提供 userSurface 函数，长度不超过 24000 字符。');
        const candidate = before.clone();
        candidate.uuid = before.uuid;
        candidate.userData.engine.shaderCode = code;
        this._prepareMaterial(candidate);
        const testScene = new THREE.Scene();
        testScene.environment = this.scene.environment;
        testScene.add(new THREE.HemisphereLight(0xffffff, 0x222222, 1));
        const testGeometry = new THREE.SphereGeometry(1, 8, 6);
        const mesh = new THREE.Mesh(testGeometry, candidate);
        testScene.add(mesh);
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10);
        camera.position.z = 3;
        const target = new THREE.WebGLRenderTarget(1, 1);
        const previousTarget = this.renderer.getRenderTarget();
        const previousHandler = this.renderer.debug.onShaderError;
        const errors = [];
        this.renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
            errors.push(gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment), gl.getProgramInfoLog(program));
        };
        try {
            this.renderer.setRenderTarget(target);
            this.renderer.compile(testScene, camera);
            // Three.js 版本固定为 r170，先检查已链接程序，避免对失败程序执行 draw。
            const compiled = this.renderer.properties.get(candidate).currentProgram;
            const gl = this.renderer.getContext();
            if (!compiled || !gl.getProgramParameter(compiled.program, gl.LINK_STATUS)) {
                if (compiled) errors.push(gl.getShaderInfoLog(compiled.vertexShader), gl.getShaderInfoLog(compiled.fragmentShader), gl.getProgramInfoLog(compiled.program));
                throw new Error(errors.filter(Boolean).join('\n') || 'Shader 编译失败。');
            }
            this.renderer.render(testScene, camera);
            if (errors.length) throw new Error(errors.filter(Boolean).join('\n') || 'Shader 编译失败。');
        } catch (error) {
            candidate.dispose();
            throw error;
        } finally {
            this.renderer.debug.onShaderError = previousHandler;
            this.renderer.setRenderTarget(previousTarget);
            testGeometry.dispose();
            target.dispose();
        }
        this.materials.set(id, candidate);
        this._replaceMaterialReferences(before, candidate);
        before.dispose();
        this._emit('change', { action: 'shader', id });
    }

    clearShader(id) { this.applyShader(id, ''); }

    addPrimitive(kind = 'cube', name) {
        const normalized = String(kind).toLowerCase();
        let geometry;
        if (normalized === 'sphere') geometry = new THREE.SphereGeometry(1, 48, 24);
        else if (normalized === 'plane') { geometry = new THREE.PlaneGeometry(2, 2); geometry.rotateX(-Math.PI / 2); }
        else if (normalized === 'cylinder') geometry = new THREE.CylinderGeometry(1, 1, 2, 48);
        else if (normalized === 'cone') geometry = new THREE.ConeGeometry(1, 2, 48);
        else if (normalized === 'torus') geometry = new THREE.TorusGeometry(0.8, 0.25, 20, 64);
        else if (normalized === 'cube' || normalized === 'box') geometry = new THREE.BoxGeometry(2, 2, 2);
        else throw new Error(`未知几何体 ${kind}`);
        if (!this.materials.size) this.createMaterial({ name: 'Neutral' });
        const mesh = new THREE.Mesh(geometry, this.materials.values().next().value);
        mesh.userData.primitive = normalized;
        geometry.computeBoundingBox();
        mesh.position.set(this.controls.target.x, -geometry.boundingBox.min.y + (normalized === 'plane' ? 0.01 : 0), this.controls.target.z);
        return this.addObject(mesh, { name: name || `${kind} ${this.objects.size + 1}`, normalize: false });
    }

    addObject(object, { name, normalize = true } = {}) {
        if (!object?.isObject3D) throw new Error('需要有效的 Three.js 模型。');
        let root = object;
        if (normalize) {
            object.updateMatrixWorld(true);
            const bounds = new THREE.Box3().setFromObject(object);
            if (bounds.isEmpty()) throw new Error('模型中没有可显示的几何体。');
            const size = bounds.getSize(new THREE.Vector3());
            const factor = 2.4 / Math.max(size.x, size.y, size.z, 0.0001);
            const center = bounds.getCenter(new THREE.Vector3());
            const normalizedGroup = new THREE.Group();
            normalizedGroup.scale.setScalar(factor);
            normalizedGroup.position.set(-center.x * factor, -bounds.min.y * factor, -center.z * factor);
            normalizedGroup.add(object);
            root = new THREE.Group();
            root.add(normalizedGroup);
        }
        root.name = name || object.name || `模型 ${this.objects.size + 1}`;
        root.userData.editorKind = 'object';
        let parts = 0;
        root.traverse(child => {
            if (!child.isMesh) return;
            child.name ||= `部件 ${++parts}`;
            child.castShadow = true;
            child.receiveShadow = true;
            if (!child.geometry.attributes.normal) child.geometry.computeVertexNormals();
            this._ownedGeometries.add(child.geometry);
            child.material = Array.isArray(child.material) ? child.material.map(material => this._registerMaterial(material)) : this._registerMaterial(child.material || new THREE.MeshStandardMaterial());
        });
        this.scene.add(root);
        this.objects.set(root.uuid, root);
        this.select(root.uuid);
        this._emit('change', { action: 'createObject', id: root.uuid });
        return root.uuid;
    }

    assignMaterial(objectId, materialId, partIndex = null) {
        const object = this.getObject(objectId);
        const material = this.getMaterial(materialId);
        if (!object || !material) throw new Error('请选择有效的模型和材质。');
        this._parts(object).forEach((mesh, index) => {
            if (partIndex === null || index === Number(partIndex)) mesh.material = material;
        });
        this._emit('change', { action: 'assignMaterial', id: objectId, materialId });
    }

    _parts(object) {
        const result = [];
        object?.traverse(child => { if (child.isMesh) result.push(child); });
        return result;
    }

    updateObject(id, patch = {}) {
        const object = this.getObject(id);
        if (!object) return;
        if (patch.visible !== undefined) object.visible = Boolean(patch.visible);
        if (patch.name !== undefined) object.name = String(patch.name).trim() || object.name;
        if (patch.position || patch.rotation || patch.scale) this.updateTransform(id, patch, false);
        this._emit('change', { action: 'object', id });
    }

    addLight(type = 'point', params = {}) {
        if (this.lights.size >= 8) throw new Error('最多可创建 8 盏灯。');
        const kind = String(type).toLowerCase();
        let light;
        if (kind === 'directional') light = new THREE.DirectionalLight('#ffffff', 2);
        else if (kind === 'spot') light = new THREE.SpotLight('#ffffff', 65, 20, radians(32), 0.25, 2);
        else if (kind === 'point') light = new THREE.PointLight('#ffffff', 65, 20, 2);
        else throw new Error('未知灯光类型。');
        light.name = params.name || `${kind} ${this.lights.size + 1}`;
        light.userData.editorKind = 'light';
        light.userData.lightType = kind;
        light.position.set(-3, 5, 4);
        light.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0));
        light.castShadow = kind !== 'point';
        light.shadow.mapSize.set(1024, 1024);
        if (light.isDirectionalLight) {
            Object.assign(light.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 0.1, far: 80 });
            light.shadow.camera.updateProjectionMatrix();
        }
        this.scene.add(light);
        if (light.target) this.scene.add(light.target);
        this.lights.set(light.uuid, light);
        this._createLightHelper(light);
        this.updateLight(light.uuid, params);
        this.select(light.uuid);
        this._emit('change', { action: 'createLight', id: light.uuid });
        return light.uuid;
    }

    updateLight(id, patch = {}) {
        const light = this.getLight(id);
        if (!light) return;
        if (patch.name !== undefined) light.name = String(patch.name).trim() || light.name;
        if (patch.color !== undefined) light.color.set(patch.color);
        if (patch.intensity !== undefined || patch.power !== undefined) light.intensity = clamp(Number(patch.intensity ?? patch.power), 0, 3000);
        if (patch.range !== undefined && !light.isDirectionalLight) light.distance = clamp(Number(patch.range), 0.1, 200);
        if (patch.position) light.position.fromArray(patch.position);
        if (patch.rotation) light.rotation.set(...patch.rotation.map(radians));
        if (patch.direction) {
            const direction = vector(patch.direction);
            if (direction.lengthSq() < 1e-8) direction.set(0, -1, 0);
            light.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), direction.normalize());
        }
        if (patch.angle !== undefined && light.isSpotLight) light.angle = radians(clamp(Number(patch.angle), 1, 89));
        if (patch.penumbra !== undefined && light.isSpotLight) light.penumbra = clamp(Number(patch.penumbra), 0, 1);
        if (patch.visible !== undefined || patch.enabled !== undefined) light.visible = Boolean(patch.visible ?? patch.enabled);
        this._syncLight(light);
        this._emit('change', { action: 'light', id });
    }

    _createLightHelper(light) {
        const group = new THREE.Group();
        const marker = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 8), new THREE.MeshBasicMaterial({ color: light.color, toneMapped: false }));
        marker.userData.editorLightId = light.uuid;
        group.add(marker);
        const circles = new THREE.Group();
        if (light.isPointLight) {
            const vertices = [];
            for (let i = 0; i < 65; i++) { const angle = i * Math.PI * 2 / 64; vertices.push(new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0)); }
            for (let axis = 0; axis < 3; axis++) {
                const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(vertices), new THREE.LineBasicMaterial({ color: light.color, transparent: true, opacity: 0.25 }));
                if (axis === 1) line.rotation.x = Math.PI / 2;
                if (axis === 2) line.rotation.y = Math.PI / 2;
                circles.add(line);
            }
            group.add(circles);
        }
        let shape = null;
        if (light.isSpotLight) { shape = new THREE.SpotLightHelper(light); this.overlayScene.add(shape); }
        const arrow = light.isDirectionalLight ? new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), 0.8, light.color.getHex(), 0.2, 0.1) : null;
        if (arrow) this.overlayScene.add(arrow);
        this.overlayScene.add(group);
        this.lightHelpers.set(light.uuid, { group, marker, circles, shape, arrow });
    }

    _syncLight(light) {
        const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(light.quaternion).normalize();
        if (light.target) { light.target.position.copy(light.position).add(direction); light.target.updateMatrixWorld(true); }
        const helper = this.lightHelpers.get(light.uuid);
        if (!helper) return;
        const active = this.selectedId === light.uuid;
        const color = active ? new THREE.Color('#ffb733') : light.color;
        helper.group.position.copy(light.position);
        helper.group.visible = this.showLightHelpers;
        helper.marker.material.color.copy(color);
        helper.marker.material.opacity = light.visible ? 1 : 0.4;
        helper.marker.material.transparent = !light.visible;
        const distance = this.camera.position.distanceTo(light.position);
        helper.marker.scale.setScalar(Math.max(0.3, distance / 7));
        helper.circles.scale.setScalar(light.distance || 1);
        helper.circles.children.forEach(line => { line.material.color.copy(color); line.material.opacity = active ? 0.55 : 0.16; });
        if (helper.shape) { helper.shape.visible = this.showLightHelpers; helper.shape.update(); }
        if (helper.arrow) {
            helper.arrow.visible = this.showLightHelpers;
            helper.arrow.position.copy(light.position);
            helper.arrow.setDirection(direction);
            helper.arrow.setColor(color);
        }
    }

    _disposeLightHelper(id) {
        const helper = this.lightHelpers.get(id);
        if (!helper) return;
        [helper.group, helper.shape, helper.arrow].filter(Boolean).forEach(object => {
            object.removeFromParent();
            object.traverse(child => {
                child.geometry?.dispose();
                if (child.material) materialsOf(child).forEach(material => material.dispose());
            });
        });
        this.lightHelpers.delete(id);
    }

    select(id, partIndex = 0) {
        if (!this.objects.has(id) && !this.lights.has(id)) id = null;
        this.selectedId = id;
        this.selectedPartIndex = partIndex;
        this.transform.detach();
        if (id && this.gizmo.enabled) this.transform.attach(this.getObject(id) || this.getLight(id));
        this.transform.enabled = Boolean(id && this.gizmo.enabled);
        this.transform.getHelper().visible = this.transform.enabled;
        this.outline.selectedObjects = this.objects.has(id) ? [this.objects.get(id)] : [];
        this._emit('selection', { id, kind: this.objects.has(id) ? 'object' : this.lights.has(id) ? 'light' : null, partIndex });
    }

    getPick(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        if (!rect.width || !rect.height || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
        this.scene.updateMatrixWorld(true);
        this.overlayScene.updateMatrixWorld(true);
        this.camera.updateMatrixWorld(true);
        this._raycaster.setFromCamera(new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, 1 - (clientY - rect.top) / rect.height * 2), this.camera);
        const markers = [...this.lightHelpers.values()].map(helper => helper.marker).filter(marker => marker.parent.visible);
        const marker = this._raycaster.intersectObjects(markers, false)[0];
        if (marker) return { id: marker.object.userData.editorLightId, partIndex: 0, kind: 'light' };
        const hits = this._raycaster.intersectObjects([...this.objects.values()].filter(object => object.visible), true);
        for (const hit of hits) {
            if (!hit.object.isMesh) continue;
            let node = hit.object;
            let visible = true;
            while (node && !this.objects.has(node.uuid)) { visible &&= node.visible; node = node.parent; }
            if (node && visible) return { id: node.uuid, partIndex: this._parts(node).indexOf(hit.object), kind: 'object' };
        }
        return null;
    }

    remove(id = this.selectedId) {
        const node = this.getObject(id) || this.getLight(id);
        if (!node) return;
        if (node.target) node.target.removeFromParent();
        node.removeFromParent();
        this._disposeLightHelper(id);
        this.objects.delete(id);
        this.lights.delete(id);
        if (id === this.selectedId) this.select(null);
        this._emit('change', { action: 'remove', id });
    }

    rename(id, name) {
        const node = this.getObject(id) || this.getLight(id);
        if (!node) return;
        const trimmed = String(name).trim();
        if (!trimmed) throw new Error('名称不能为空。');
        node.name = trimmed;
        this._emit('change', { action: 'rename', id });
    }

    getTransform(id) {
        const node = this.getObject(id) || this.getLight(id);
        if (!node) return null;
        return { position: node.position.toArray(), rotation: [node.rotation.x, node.rotation.y, node.rotation.z].map(degrees), scale: node.scale.toArray() };
    }

    updateTransform(id, transform = {}, emit = true) {
        const node = this.getObject(id) || this.getLight(id);
        if (!node) return;
        if (transform.position) node.position.fromArray(transform.position);
        if (transform.rotation) node.rotation.set(...transform.rotation.map(radians));
        if (transform.quaternion) node.quaternion.fromArray(transform.quaternion).normalize();
        if (transform.scale) node.scale.fromArray(transform.scale).max(new THREE.Vector3(0.001, 0.001, 0.001));
        node.updateMatrixWorld(true);
        if (node.isLight) this._syncLight(node);
        if (emit) this._emit('change', { action: 'transform', id });
    }

    setTransform(id, transform) { this.updateTransform(id, transform); }

    setGizmo(enabled, mode = this.gizmo.mode) {
        const aliases = { move: 'translate', rotation: 'rotate' };
        mode = aliases[mode] || mode;
        if (!['translate', 'rotate', 'scale'].includes(mode)) throw new Error('未知坐标轴模式。');
        this.gizmo = { enabled: Boolean(enabled), mode };
        this.transform.setMode(mode);
        this.transform.setSpace(mode === 'scale' ? 'local' : 'world');
        this.select(this.selectedId, this.selectedPartIndex);
    }

    focus(id = null) {
        const bounds = new THREE.Box3();
        if (this.objects.has(id)) bounds.setFromObject(this.getObject(id));
        else if (this.lights.has(id)) {
            const light = this.getLight(id);
            const extent = Math.min(light.distance || 2, 8);
            bounds.setFromCenterAndSize(light.position, new THREE.Vector3().setScalar(extent * 2));
        } else this.objects.forEach(object => {
            if (object.visible && !object.userData.referenceFloor) bounds.union(new THREE.Box3().setFromObject(object));
        });
        if (bounds.isEmpty()) return;
        const center = bounds.getCenter(new THREE.Vector3());
        const radius = Math.max(0.1, bounds.getSize(new THREE.Vector3()).length() / 2);
        const angle = Math.min(radians(this.camera.fov / 2), Math.atan(Math.tan(radians(this.camera.fov / 2)) * this.camera.aspect));
        const distance = radius / Math.sin(angle) * 1.12;
        const direction = this.camera.position.clone().sub(this.controls.target).normalize();
        this.controls.target.copy(center);
        this.camera.position.copy(center).addScaledVector(direction, distance);
        this.controls.update();
    }

    setLayer(name) {
        const aliases = { albedo: 'baseColor', basecolor: 'baseColor', metalness: 'metallic', AO: 'ao', directDiffuse: 'diffuse', directSpecular: 'specular', HDR: 'hdr', worldNormal: 'normal', worldPosition: 'position' };
        name = aliases[name] || name;
        if (!RENDER_LAYERS.some(layer => layer.value === name)) throw new Error('未知检查分层。');
        this.layer = name;
        this._layerUniform.value = RENDER_LAYERS.findIndex(layer => layer.value === name);
        this.wirePass.enabled = name === 'wireframe';
        this._emit('change', { action: 'layer' });
    }

    setBackground(color) { this.background = colorString(new THREE.Color(color)); this._applySky(); this._emit('change', { action: 'background' }); }
    setExposure(value) { this.renderer.toneMappingExposure = clamp(Number(value), 0.05, 10); this._emit('change', { action: 'exposure' }); }
    setAmbient(value) { this.hemisphere.intensity = clamp(Number(value), 0, 3); this._emit('change', { action: 'ambient' }); }

    setSky(patch = {}) {
        if (!this._environment && (patch.enabled || patch.visible)) this._environment = this._proceduralSky();
        Object.assign(this.sky, patch);
        this.sky.intensity = clamp(Number(this.sky.intensity), 0, 20);
        this.sky.rotation = Number(this.sky.rotation) || 0;
        this.sky.blur = clamp(Number(this.sky.blur), 0, 1);
        this._applySky();
        this._emit('change', { action: 'sky' });
    }

    _applySky() {
        this.scene.environment = this.sky.enabled && this._environment ? this._environment.target.texture : null;
        this.scene.environmentIntensity = this.sky.intensity;
        this.scene.background = this.sky.visible && this._environment ? this._environment.source : new THREE.Color(this.background);
        this.scene.backgroundIntensity = this.sky.intensity;
        this.scene.backgroundBlurriness = this.sky.blur;
        this.scene.environmentRotation.set(0, radians(this.sky.rotation), 0);
        this.scene.backgroundRotation.copy(this.scene.environmentRotation);
    }

    _bakeEnvironment(source, name, width, height) {
        source.mapping = THREE.EquirectangularReflectionMapping;
        source.colorSpace = THREE.LinearSRGBColorSpace;
        source.minFilter = source.magFilter = THREE.LinearFilter;
        source.wrapS = THREE.RepeatWrapping;
        source.wrapT = THREE.ClampToEdgeWrapping;
        source.needsUpdate = true;
        let target;
        try { target = this.pmrem.fromEquirectangular(source); }
        catch (error) { source.dispose(); throw error; }
        const environment = { source, target, name, width, height };
        this._environments.add(environment);
        return environment;
    }

    _proceduralSky() {
        const width = 512, height = 256;
        const pixels = new Uint16Array(width * height * 4);
        const sun = new THREE.Vector3(-0.65, 0.5, 0.45).normalize();
        const direction = new THREE.Vector3();
        const horizon = new THREE.Color().setRGB(0.43, 0.48, 0.57);
        const color = new THREE.Color();
        const top = new THREE.Color().setRGB(0.075, 0.21, 0.49);
        const bottom = new THREE.Color().setRGB(0.035, 0.045, 0.065);
        for (let y = 0; y < height; y++) {
            const latitude = (y + 0.5) / height * Math.PI - Math.PI / 2;
            for (let x = 0; x < width; x++) {
                const longitude = ((x + 0.5) / width - 0.5) * Math.PI * 2;
                direction.set(Math.cos(latitude) * Math.cos(longitude), Math.sin(latitude), Math.cos(latitude) * Math.sin(longitude));
                color.copy(horizon).lerp(direction.y >= 0 ? top : bottom, direction.y >= 0 ? Math.sqrt(direction.y) : Math.min(1, -direction.y * 4));
                const solar = Math.exp((direction.dot(sun) - 1) * 450);
                const i = (y * width + x) * 4;
                pixels[i] = THREE.DataUtils.toHalfFloat(color.r + 34 * solar);
                pixels[i + 1] = THREE.DataUtils.toHalfFloat(color.g + 27 * solar);
                pixels[i + 2] = THREE.DataUtils.toHalfFloat(color.b + 18 * solar);
                pixels[i + 3] = THREE.DataUtils.toHalfFloat(1);
            }
        }
        return this._bakeEnvironment(new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType), '程序天空', width, height);
    }

    createProceduralSky() {
        this._skySerial++;
        this._environment = this._proceduralSky();
        this.setSky({ enabled: true });
        return this._environment;
    }

    async loadHDR(file) {
        const serial = ++this._skySerial;
        if (file.size > 256 * 1024 * 1024) throw new Error('HDR 文件大小超过 256 MiB。');
        const bytes = await file.arrayBuffer();
        const header = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(4096, bytes.byteLength)));
        const dimensions = header.match(/-Y\s+(\d+)\s+\+X\s+(\d+)/);
        if (!dimensions) throw new Error('请选择 Radiance .hdr 全景文件。');
        const height = Number(dimensions[1]), width = Number(dimensions[2]);
        if (width < 1 || height < 1 || width > 16384 || height > 8192 || width * height > 33554432) throw new Error('HDR 超过 8K 全景解码预算。');
        const parsed = new RGBELoader().setDataType(THREE.HalfFloatType).parse(bytes);
        if (!parsed) throw new Error('HDR 解码失败。');
        // 正半浮点编码随数值递增，直接检查位模式即可清理 NaN、无穷和异常负值。
        // 在任何缩小或直接上传分支之前清理，避免无效像素进入 PMREM 积分。
        const halfCeiling = THREE.DataUtils.toHalfFloat(60000);
        const halfOne = THREE.DataUtils.toHalfFloat(1);
        for (let i = 0; i < parsed.data.length; i += 4) {
            for (let channel = 0; channel < 3; channel++) {
                const value = parsed.data[i + channel];
                parsed.data[i + channel] = (value & 0x8000) || (value & 0x7c00) === 0x7c00 ? 0 : Math.min(value, halfCeiling);
            }
            parsed.data[i + 3] = halfOne;
        }
        const scale = Math.min(1, 4096 / width, 2048 / height, this.renderer.capabilities.maxTextureSize / width, this.renderer.capabilities.maxTextureSize / height);
        const targetWidth = Math.max(1, Math.floor(width * scale));
        const targetHeight = Math.max(1, Math.floor(height * scale));
        let data = parsed.data;
        if (targetWidth !== width || targetHeight !== height) {
            data = new Uint16Array(targetWidth * targetHeight * 4);
            for (let y = 0; y < targetHeight; y++) for (let x = 0; x < targetWidth; x++) {
                const left = Math.floor(x * width / targetWidth), right = Math.floor((x + 1) * width / targetWidth);
                const top = Math.floor(y * height / targetHeight), bottom = Math.floor((y + 1) * height / targetHeight);
                for (let channel = 0; channel < 3; channel++) {
                    let sum = 0;
                    for (let sy = top; sy < bottom; sy++) for (let sx = left; sx < right; sx++) sum += THREE.DataUtils.fromHalfFloat(parsed.data[(sy * width + sx) * 4 + channel]);
                    data[(y * targetWidth + x) * 4 + channel] = THREE.DataUtils.toHalfFloat(clamp(sum / ((right - left) * (bottom - top)), 0, 60000));
                }
                data[(y * targetWidth + x) * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
            }
        }
        const source = new THREE.DataTexture(data, targetWidth, targetHeight, THREE.RGBAFormat, THREE.HalfFloatType);
        source.flipY = true;
        const candidate = this._bakeEnvironment(source, file.name, targetWidth, targetHeight);
        if (serial !== this._skySerial || this._disposed) {
            candidate.source.dispose(); candidate.target.dispose(); this._environments.delete(candidate);
            throw new Error('已取消较早的天空加载。');
        }
        this._environment = candidate;
        this.setSky({ enabled: true, visible: true });
        return candidate;
    }

    // 快照克隆变换和材质参数，几何与纹理保持共享；稳定 UUID 让时间轴轨道在撤销后继续工作。
    _cloneTree(root, materialMap) {
        const cloned = cloneSkeleton(root);
        const preserve = (source, target) => {
            target.uuid = source.uuid;
            if (source.isMesh) target.material = Array.isArray(source.material) ? source.material.map(material => materialMap.get(material.uuid)) : materialMap.get(source.material.uuid);
            source.children.forEach((child, i) => preserve(child, target.children[i]));
        };
        preserve(root, cloned);
        return cloned;
    }

    captureState() {
        const materials = new Map([...this.materials].map(([id, material]) => {
            const clone = material.clone(); clone.uuid = id; return [id, clone];
        }));
        return {
            materials,
            objects: [...this.objects.values()].map(object => this._cloneTree(object, materials)),
            lights: [...this.lights.values()].map(light => { const copy = light.clone(); copy.uuid = light.uuid; return copy; }),
            environment: this._environment, sky: { ...this.sky }, background: this.background,
            layer: this.layer, exposure: this.renderer.toneMappingExposure, depthRange: this.depthRange,
            selectedId: this.selectedId, selectedPartIndex: this.selectedPartIndex,
            gizmo: { ...this.gizmo }, ambient: this.hemisphere.intensity, showLightHelpers: this.showLightHelpers,
        };
    }

    restoreState(state) {
        this._restoring = true;
        this._skySerial++;
        try {
            this.transform.detach();
            this.objects.forEach(object => object.removeFromParent());
            this.lights.forEach(light => { light.removeFromParent(); light.target?.removeFromParent(); this._disposeLightHelper(light.uuid); });
            this.materials.forEach(material => material.dispose());
            this.materials = new Map([...state.materials].map(([id, material]) => {
                const copy = material.clone(); copy.uuid = id; this._prepareMaterial(copy); return [id, copy];
            }));
            this.objects.clear();
            state.objects.forEach(object => { const copy = this._cloneTree(object, this.materials); this.scene.add(copy); this.objects.set(copy.uuid, copy); });
            this.lights.clear();
            state.lights.forEach(light => {
                const copy = light.clone(); copy.uuid = light.uuid; this.scene.add(copy);
                if (copy.target) this.scene.add(copy.target);
                this.lights.set(copy.uuid, copy); this._createLightHelper(copy);
            });
            this._environment = state.environment;
            this.sky = { ...state.sky }; this.background = state.background;
            this.depthRange = state.depthRange;
            this.hemisphere.intensity = state.ambient;
            this.showLightHelpers = state.showLightHelpers;
            this.renderer.toneMappingExposure = state.exposure;
            this._applySky(); this.setLayer(state.layer);
            this.setGizmo(state.gizmo.enabled, state.gizmo.mode);
            this.select(state.selectedId, state.selectedPartIndex);
        } finally { this._restoring = false; }
        this._emit('selection', { id: this.selectedId, partIndex: this.selectedPartIndex });
        this._emit('change', { action: 'restore' });
    }

    getState() {
        return {
            objects: [...this.objects].map(([id, object]) => ({ id, name: object.name, kind: object.userData.primitive || 'model', visible: object.visible, ...this.getTransform(id), parts: this._parts(object).map((mesh, index) => ({ index, name: mesh.name, materialId: materialsOf(mesh)[0]?.uuid, materialIds: materialsOf(mesh).map(material => material.uuid) })) })),
            materials: [...this.materials].map(([id, material]) => ({ id, name: material.name, color: colorString(material.color), metallic: material.metalness, roughness: material.roughness, ao: material.userData.engine.ao, maps: { ...material.userData.engine.maps }, shaderCode: material.userData.engine.shaderCode })),
            lights: [...this.lights].map(([id, light]) => ({ id, name: light.name, type: light.userData.lightType, color: colorString(light.color), intensity: light.intensity, range: light.distance || 0, ...this.getTransform(id), direction: new THREE.Vector3(0, 0, -1).applyQuaternion(light.quaternion).toArray(), angle: light.angle ? degrees(light.angle) : 32, penumbra: light.penumbra || 0, visible: light.visible, enabled: light.visible })),
            selectedId: this.selectedId, selectedPartIndex: this.selectedPartIndex,
            selectedKind: this.objects.has(this.selectedId) ? 'object' : this.lights.has(this.selectedId) ? 'light' : null,
            layer: this.layer, background: this.background, exposure: this.renderer.toneMappingExposure,
            ambient: this.hemisphere.intensity, showLightHelpers: this.showLightHelpers,
            sky: { ...this.sky, name: this._environment?.name || '', width: this._environment?.width || 0, height: this._environment?.height || 0 },
            gizmo: { ...this.gizmo }, stats: this.stats || { draws: 0, triangles: 0, fps: 0 },
        };
    }

    resize() {
        const rect = this.canvas.getBoundingClientRect();
        const width = Math.max(1, Math.round(rect.width)), height = Math.max(1, Math.round(rect.height));
        const ratio = Math.min(window.devicePixelRatio || 1, 2, 2560 / Math.max(width, height));
        if (this._width === width && this._height === height && this._pixelRatio === ratio) return;
        this._width = width; this._height = height; this._pixelRatio = ratio;
        this.renderer.setPixelRatio(ratio); this.renderer.setSize(width, height, false);
        this.composer.setPixelRatio(ratio); this.composer.setSize(width, height);
        this.camera.aspect = width / height; this.camera.updateProjectionMatrix();
    }

    render() {
        if (this._disposed) return;
        this.resize();
        const now = performance.now();
        const dt = Math.min(0.1, (now - this._lastRenderTime) / 1000);
        this._lastRenderTime = now;
        this._timeUniform.value = (now - this._startTime) / 1000;
        if (!this.transform.dragging && !this._editableTarget(document.activeElement) && this.canvas.matches(':hover')) {
            const forward = this.controls.target.clone().sub(this.camera.position).normalize();
            const right = forward.clone().cross(this.camera.up).normalize();
            const motion = new THREE.Vector3();
            const pressed = name => this._keys.has(name) ? 1 : 0;
            motion.addScaledVector(forward, pressed('KeyW') - pressed('KeyS'));
            motion.addScaledVector(right, pressed('KeyD') - pressed('KeyA'));
            motion.y += pressed('KeyE') - pressed('KeyQ');
            if (motion.lengthSq()) { motion.normalize().multiplyScalar(dt * 4); this.camera.position.add(motion); this.controls.target.add(motion); }
        }
        this.controls.update();
        const radius = this.camera.position.distanceTo(this.controls.target);
        const near = Math.max(0.025, radius / 10000), far = Math.max(160, radius * 5);
        if (this.camera.near !== near || this.camera.far !== far) { this.camera.near = near; this.camera.far = far; this.camera.updateProjectionMatrix(); }
        this._nearUniform.value = near; this._farUniform.value = far; this._depthUniform.value = this.depthRange;
        this.lights.forEach(light => this._syncLight(light));
        const selectedObject = this.getObject(this.selectedId);
        const selectedNode = selectedObject || this.getLight(this.selectedId);
        this.transform.enabled = Boolean(this.gizmo.enabled && selectedNode && (selectedNode.isLight || selectedNode.visible));
        this.transform.getHelper().visible = this.transform.enabled;
        this.outline.selectedObjects = selectedObject?.visible ? [selectedObject] : [];
        this.renderer.toneMapping = DATA_LAYERS.has(this.layer) ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
        this.renderer.info.reset();
        this.composer.render(dt);
        const previousClear = this.renderer.autoClear;
        this.renderer.autoClear = false;
        this.renderer.clearDepth();
        this.renderer.render(this.overlayScene, this.camera);
        this.renderer.autoClear = previousClear;
        this.stats = { draws: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles, fps: dt > 0 ? Math.round(1 / dt) : 0 };
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this._skySerial++;
        this._resizeObserver.disconnect();
        this.canvas.removeEventListener('pointerdown', this._onPointerDown);
        this.canvas.removeEventListener('pointerup', this._onPointerUp);
        this.canvas.removeEventListener('contextmenu', this._onContext);
        window.removeEventListener('keydown', this._onKeyDown);
        window.removeEventListener('keyup', this._onKeyUp);
        window.removeEventListener('blur', this._onBlur);
        this.controls.dispose(); this.transform.dispose();
        [...this.lightHelpers.keys()].forEach(id => this._disposeLightHelper(id));
        this.materials.forEach(material => material.dispose());
        this._ownedGeometries.forEach(geometry => geometry.dispose());
        this._ownedTextures.forEach(texture => texture.dispose());
        this._environments.forEach(environment => { environment.source.dispose(); environment.target.dispose(); });
        this.outline.dispose(); this.outputPass.dispose(); this.composer.dispose();
        this.pmrem.dispose(); this.renderer.dispose();
    }
}
