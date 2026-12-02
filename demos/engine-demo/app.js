import * as THREE from './vendor/three.module.js';
import { Engine } from './engine.js';
import { loadModelFiles, disposeImportedModel } from './assets.js';
import { Timeline } from './timeline.js';

// 页面只负责界面与编辑事务；WebGL、导入、动画分别由独立模块管理。
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character]);
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const fmt = value => Number(number(value).toFixed(3));
const canvas = $('#viewport');
const timeline = new Timeline();
const engine = new Engine(canvas);
let selectedMaterial = null;
let activeTab = 'scene';
let busy = false;
let restoring = false;
let revision = 0;
let edit = null;
let refreshRequested = false;
let textureTarget = null;
let history = [];
let historyCursor = 0;
let inAction = false;
let shaderDirty = false;
let shaderEditorMaterial = null;
let rulerSignature = '';
let treeSignature = '';

const layers = { final:'PBR / 最终画面', hdr:'HDR / 亮度', diffuse:'LIGHT / 直接漫反射', specular:'LIGHT / 直接高光', ambient:'IBL / 环境光', position:'GEOMETRY / 世界位置', normal:'GEOMETRY / 世界法线', baseColor:'SURFACE / 基础颜色', metallic:'SURFACE / 金属度', roughness:'SURFACE / 粗糙度', ao:'SURFACE / 材质 AO', depth:'GEOMETRY / 线性深度', wireframe:'GEOMETRY / 线框' };
const mapNames = { baseColor:'基础颜色', normal:'法线', metallic:'金属度', roughness:'粗糙度', ao:'AO 遮蔽' };
const shaderPresets = {
  original:'vec3 userSurface(vec3 color, vec2 uv, float time) {\n  return color;\n}',
  stripes:'vec3 userSurface(vec3 color, vec2 uv, float time) {\n  float stripe = step(0.5, fract(uv.x * 12.0 + time * 0.25));\n  return mix(color * 0.2, color, stripe);\n}',
  pulse:'vec3 userSurface(vec3 color, vec2 uv, float time) {\n  float glow = 0.65 + 0.35 * sin(time * 2.0);\n  return color * glow;\n}',
};

function message(text, error = false) {
  $('#status').textContent = text;
  $('#status').title = text;
  $('#status').classList.toggle('error', error);
}

// 快照共享几何/贴图，时间轴保存纯数据；撤销不会重新请求本地文件或过期 blob URL。
function capture() {
  return { engine:engine.captureState(), timeline:timeline.exportTimeline(), material:selectedMaterial };
}
function signature() {
  const state = engine.getState();
  const animation = timeline.exportTimeline();
  return JSON.stringify({ objects:state.objects, materials:state.materials, lights:state.lights, sky:state.sky, background:state.background, tracks:animation.tracks, duration:animation.duration });
}
function beginEdit(label) {
  if (restoring || edit || busy) return;
  timeline.playing = false;
  edit = { label, before:capture(), signature:signature() };
}
function finishEdit() {
  if (!edit || inAction) return;
  const entry = edit;
  edit = null;
  if (entry.signature !== signature()) {
    history.splice(historyCursor);
    history.push({ label:entry.label, before:entry.before, after:capture() });
    if (history.length > 32) history.shift();
    historyCursor = history.length;
    revision++;
  }
  updateHistoryButtons();
}
function restore(snapshot) {
  restoring = true;
  try {
    timeline.playing = false;
    engine.restoreState(snapshot.engine);
    timeline.importTimeline(snapshot.timeline);
    selectedMaterial = snapshot.material;
    revision++;
  } finally { restoring = false; }
  refresh(true);
}
function undo() {
  finishEdit();
  if (!historyCursor || busy) return;
  const entry = history[--historyCursor];
  restore(entry.before);
  message(`已撤销：${entry.label}`);
}
function redo() {
  finishEdit();
  if (historyCursor >= history.length || busy) return;
  const entry = history[historyCursor++];
  restore(entry.after);
  message(`已重做：${entry.label}`);
}
function updateHistoryButtons() {
  $('#undo').disabled = historyCursor === 0 || busy;
  $('#redo').disabled = historyCursor === history.length || busy;
}
function action(label, operation) {
  if (busy) return;
  finishEdit();
  beginEdit(label);
  inAction = true;
  try { operation(); inAction = false; finishEdit(); refresh(true); }
  catch (error) { inAction = false; const old = edit?.before; edit = null; if (old) restore(old); message(error.message, true); }
}
async function asyncAction(label, operation) {
  if (busy) return;
  finishEdit();
  beginEdit(label);
  const old = edit?.before;
  busy = true;
  inAction = true;
  document.body.classList.add('busy');
  message(`${label}，请稍候…`);
  try { await operation(); busy = false; inAction = false; finishEdit(); refresh(true); }
  catch (error) { busy = false; inAction = false; edit = null; if (old) restore(old); message(error.message || String(error), true); }
  finally { busy = false; inAction = false; document.body.classList.remove('busy'); updateHistoryButtons(); }
}

function activateTab(name) {
  finishEdit();
  activeTab = name;
  document.querySelectorAll('[data-tab]').forEach(button => {
    button.classList.toggle('active', button.dataset.tab === name);
    button.setAttribute('aria-selected', String(button.dataset.tab === name));
  });
  document.querySelectorAll('.tab-panel').forEach(panel => panel.hidden = panel.id !== `tab-${name}`);
  refresh(true);
}
function requestRefresh() {
  if (refreshRequested || restoring) return;
  refreshRequested = true;
  requestAnimationFrame(() => { refreshRequested = false; refresh(false); });
}
function selectedObject() { return engine.getObject(engine.selectedId); }
function selectedLight() { return engine.getLight(engine.selectedId); }
function selectedInfo(state = engine.getState()) { return state.objects.find(object => object.id === state.selectedId); }
function ensureMaterial(state) {
  if (!state.materials.some(material => material.id === selectedMaterial)) selectedMaterial = state.materials[0]?.id ?? null;
  return state.materials.find(material => material.id === selectedMaterial);
}

function renameRow(row, id, name) {
  finishEdit();
  const input = document.createElement('input');
  input.className = 'inline-name';
  input.value = name;
  input.setAttribute('aria-label','修改对象名称');
  row.replaceChildren(input);
  input.focus(); input.select();
  let done = false;
  const finish = cancelled => {
    if (done) return;
    done = true;
    treeSignature = '';
    const value = input.value.trim();
    if (!cancelled && value && value !== name) action('重命名',() => engine.rename(id,value));
    else { if (!cancelled && !value) message('名称不能为空。',true); refresh(true); }
    canvas.focus({ preventScroll:true });
  };
  input.addEventListener('blur',() => finish(false));
  input.addEventListener('keydown',event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(event.key === 'Escape'); }
  });
}

function renderTree(state) {
  const currentSignature = JSON.stringify([state.objects.map(item => [item.id,item.name,item.visible,item.parts?.length]),state.lights.map(item => [item.id,item.name,item.type])]);
  if (treeSignature === currentSignature) {
    $('#scene-tree').querySelectorAll('[data-object]').forEach(row => { row.classList.toggle('selected',row.dataset.object === state.selectedId); row.setAttribute('aria-selected',String(row.dataset.object === state.selectedId)); });
    return;
  }
  treeSignature = currentSignature;
  const rows = (items, kind) => items.map(item => `<button class="tree-row ${item.id === state.selectedId ? 'selected' : ''}" data-object="${esc(item.id)}" role="option" aria-selected="${item.id === state.selectedId}"><span class="tree-icon">${kind === 'light' ? '☼' : '◇'}</span><span class="tree-label">${esc(item.name)}</span><span class="tree-count">${kind === 'light' ? ({point:'点光',directional:'方向',spot:'聚光'}[item.type] || '') : `${item.parts?.length || 1} 部件`}</span></button>`).join('');
  $('#scene-tree').innerHTML = `<div class="tree-heading">OBJECTS</div>${rows(state.objects,'object')}<div class="tree-heading">LIGHTS</div>${rows(state.lights,'light')}`;
  $('#object-count').textContent = `${state.objects.length} 个模型`;
  $('#scene-tree').querySelectorAll('[data-object]').forEach(row => {
    row.addEventListener('click',() => { if (engine.selectedId !== row.dataset.object) { finishEdit(); engine.select(row.dataset.object); refresh(true); } });
    row.addEventListener('dblclick',() => { const item = [...state.objects,...state.lights].find(value => value.id === row.dataset.object); if (item) renameRow(row,item.id,item.name); });
  });
}

function vectorFields(key, label, values, { step = 0.05, min = '', max = '' } = {}) {
  return `<div class="vector-label">${label}</div><div class="vector-row">${values.map((value,index) => `<label><span>${'XYZ'[index]}</span><input type="number" data-vector="${key}" data-axis="${index}" data-edit="${label}" value="${fmt(value)}" step="${step}" ${min !== '' ? `min="${min}"` : ''} ${max !== '' ? `max="${max}"` : ''} aria-label="${label} ${'XYZ'[index]}"></label>`).join('')}</div>`;
}
function options(items, selected, original = false) {
  return (original ? '<option value="">各部件原材质</option>' : '') + items.map(item => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.name)}</option>`).join('');
}
function bindContinuous(element, label, apply, eventType = 'input') {
  element.addEventListener(eventType,() => {
    beginEdit(label);
    try { apply(element); requestRefresh(); }
    catch (error) { message(error.message,true); }
  });
  element.addEventListener('change',() => { finishEdit(); requestRefresh(); });
  element.addEventListener('blur',() => { finishEdit(); requestRefresh(); });
}

function renderObjectInspector(state) {
  const item = selectedInfo(state);
  const panel = $('#object-inspector');
  if (!item) { panel.innerHTML = `<div class="empty-state">${selectedLight() ? '已选择灯光，请在“灯光”页调整参数。' : '选择一个模型，调整它的变换和材质。'}</div>`; return; }
  panel.innerHTML = `<div class="properties-title"><span class="type-label">OBJECT</span>${esc(item.name)}</div><label class="check"><input id="object-visible" type="checkbox" ${item.visible ? 'checked' : ''}>在场景中可见</label>${vectorFields('position','位置',item.position)}${vectorFields('rotation','旋转 / °',item.rotation,{step:1})}${vectorFields('scale','缩放',item.scale,{step:.025,min:.001,max:1000})}<div class="button-row"><button id="object-reset">重置变换</button><button id="object-remove" class="danger">删除物体</button></div><div class="property-section">MATERIAL ASSIGNMENT</div><label class="field">赋予整个物体<select id="object-material">${options(state.materials, selectedMaterial)}</select></label><div class="button-row"><button id="assign-object-material">赋予选定材质</button><button id="object-key">记录当前帧</button></div><label class="field">选中的部件<select id="object-part">${(item.parts || []).map(part => `<option value="${part.index}" ${part.index === (state.selectedPartIndex ?? 0) ? 'selected' : ''}>${esc(part.name || `部件 ${part.index+1}`)}</option>`).join('')}</select></label><button id="assign-part-material" class="small">只赋予此部件</button>`;
  panel.querySelectorAll('[data-vector]').forEach(input => bindContinuous(input,input.dataset.edit,() => {
    const values = [...panel.querySelectorAll(`[data-vector="${input.dataset.vector}"]`)].map(field => number(field.value));
    if (input.dataset.vector === 'scale') values.forEach((value,index) => values[index] = Math.max(.001,value));
    engine.updateTransform(item.id,{ [input.dataset.vector]:values });
  }));
  $('#object-visible').addEventListener('change',event => action('物体可见性',() => { engine.getObject(item.id).visible = event.target.checked; }));
  $('#object-reset').onclick = () => action('重置变换',() => engine.updateTransform(item.id,{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}));
  $('#object-remove').onclick = deleteSelection;
  $('#object-key').onclick = setKey;
  $('#object-material').onchange = event => { selectedMaterial = event.target.value; };
  $('#assign-object-material').onclick = () => action('赋予物体材质',() => engine.assignMaterial(item.id,selectedMaterial));
  $('#object-part').onchange = event => engine.select(item.id,number(event.target.value));
  $('#assign-part-material').onclick = () => action('赋予部件材质',() => engine.assignMaterial(item.id,selectedMaterial,number($('#object-part').value)));
}

function renderMaterials(state) {
  const material = ensureMaterial(state);
  const panel = $('#material-inspector');
  if (!material) { panel.innerHTML = '<div class="empty-state">创建一个 PBR 材质开始编辑。</div>'; return; }
  panel.innerHTML = `<label class="field">当前材质<select id="material-select">${options(state.materials,material.id)}</select></label><div class="material-tile" id="material-tile" draggable="true" title="拖到视口模型表面赋予材质"><span class="material-swatch" style="background-color:${/^#[0-9a-f]{6}$/i.test(material.color) ? material.color : '#888888'}"></span><div><strong>${esc(material.name)}</strong><small>拖拽到模型表面</small></div></div><label class="field">名称<input id="material-name" type="text" value="${esc(material.name)}"></label><label class="field horizontal">基础颜色<input id="material-color" type="color" value="${esc(material.color)}" aria-label="材质基础颜色"></label>${['metallic','roughness','ao'].map(key => `<label class="field">${{metallic:'金属度',roughness:'粗糙度',ao:'AO 遮蔽'}[key]}<span class="value">${fmt(material[key] ?? 1)}</span><input id="material-${key}" type="range" min="${key === 'roughness' ? .045 : 0}" max="1" step="0.005" value="${material[key] ?? 1}" aria-label="${key}"></label>`).join('')}<div class="button-row"><button id="material-assign" class="accent">赋予选中模型</button><button id="material-delete" class="danger">删除材质</button></div><div class="property-section">TEXTURE MAPS</div>${Object.entries(mapNames).map(([slot,name]) => `<div class="texture-row"><span>${name}</span><span class="texture-filename" title="${esc(material.maps?.[slot] || '')}">${esc(material.maps?.[slot] || '未加载')}</span><button data-map-load="${slot}">加载</button>${material.maps?.[slot] ? `<button data-map-clear="${slot}" title="移除贴图">×</button>` : ''}</div>`).join('')}<p class="field-note">基础色贴图按 sRGB 解码，其余贴图按线性数据处理。金属度 / 粗糙度读取红色通道。</p>`;
  $('#material-select').onchange = event => { selectedMaterial = event.target.value; refresh(true); };
  $('#material-tile').ondragstart = event => { event.dataTransfer.setData('application/x-render-material',JSON.stringify({id:material.id,revision})); event.dataTransfer.effectAllowed = 'copy'; };
  $('#material-name').addEventListener('change',event => action('重命名材质',() => { const name = event.target.value.trim(); if (!name) throw new Error('材质名称不能为空。'); engine.updateMaterial(material.id,{name}); }));
  bindContinuous($('#material-color'),'材质颜色',input => engine.updateMaterial(material.id,{color:input.value}));
  for (const key of ['metallic','roughness','ao']) bindContinuous($(`#material-${key}`),`材质 ${key}`,input => { input.previousElementSibling.textContent = fmt(input.value); engine.updateMaterial(material.id,{[key]:number(input.value)}); });
  $('#material-assign').onclick = () => action('赋予材质',() => { if (!selectedObject()) throw new Error('请先在视口选择模型。'); engine.assignMaterial(engine.selectedId,material.id); });
  $('#material-delete').onclick = () => action('删除材质',() => engine.deleteMaterial(material.id));
  panel.querySelectorAll('[data-map-load]').forEach(button => button.onclick = () => { textureTarget = {id:material.id,slot:button.dataset.mapLoad}; $('#texture-file').click(); });
  panel.querySelectorAll('[data-map-clear]').forEach(button => button.onclick = () => action('移除材质贴图',() => engine.clearTexture(material.id,button.dataset.mapClear)));
}

function renderLights(state) {
  const panel = $('#light-inspector');
  const light = state.lights.find(value => value.id === state.selectedId);
  panel.innerHTML = `<label class="field">选择灯光<select id="light-select"><option value="">请选择灯光</option>${options(state.lights,light?.id)}</select></label>`;
  $('#light-select').onchange = event => { if (event.target.value) { engine.select(event.target.value); refresh(true); } };
  if (!light) { panel.insertAdjacentHTML('beforeend','<div class="empty-state">添加灯光，或点击视口中的灯光标记。</div>'); return; }
  panel.insertAdjacentHTML('beforeend',`<div class="properties-title">${esc(light.name)}</div><label class="check"><input id="light-visible" type="checkbox" ${light.visible ? 'checked' : ''}>启用灯光</label><label class="field horizontal">颜色<input id="light-color" type="color" value="${esc(light.color)}" aria-label="灯光颜色"></label><label class="field">强度<input id="light-intensity" type="number" min="0" max="10000" step="${light.type === 'directional' ? '.1' : '1'}" value="${fmt(light.intensity)}"></label>${vectorFields('position','灯光位置',light.position)}${light.type !== 'point' ? vectorFields('direction','照射方向',light.direction || [0,-1,0]) : ''}${light.type !== 'directional' ? `<label class="field">范围<input id="light-range" type="number" min="0.1" max="200" step="0.1" value="${fmt(light.range)}"></label>` : ''}${light.type === 'spot' ? `<label class="field">光锥角度 / °<input id="light-angle" type="range" min="1" max="89" step="0.5" value="${fmt(light.angle)}"></label><label class="field">边缘柔和程度<input id="light-penumbra" type="range" min="0" max="1" step=".01" value="${light.penumbra}"></label>` : ''}<div class="button-row"><button id="light-focus">聚焦灯光</button><button id="light-delete" class="danger">删除灯光</button></div><p class="field-note">视口线框表示灯光位置和范围，选中后可直接拖动枢轴。</p>`);
  $('#light-visible').onchange = event => action('灯光开关',() => engine.updateLight(light.id,{visible:event.target.checked}));
  bindContinuous($('#light-color'),'灯光颜色',input => engine.updateLight(light.id,{color:input.value}));
  for (const key of ['intensity','range','angle','penumbra']) if ($(`#light-${key}`)) bindContinuous($(`#light-${key}`),`灯光 ${key}`,input => engine.updateLight(light.id,{[key]:Math.max(0,number(input.value))}));
  panel.querySelectorAll('[data-vector]').forEach(input => bindContinuous(input,input.dataset.edit,() => {
    const values = [...panel.querySelectorAll(`[data-vector="${input.dataset.vector}"]`)].map(field => number(field.value));
    engine.updateLight(light.id,{[input.dataset.vector]:values});
  }));
  $('#light-focus').onclick = () => engine.focus(light.id);
  $('#light-delete').onclick = deleteSelection;
}

function renderSky(state) {
  const sky = state.sky;
  $('#sky-inspector').innerHTML = `<label class="field horizontal">背景颜色<input id="background-color" type="color" value="${esc(state.background)}" aria-label="背景颜色"></label><label class="field">曝光<span class="value">${fmt(engine.renderer.toneMappingExposure)}</span><input id="exposure" type="range" min=".1" max="4" step=".01" value="${engine.renderer.toneMappingExposure}"></label><div class="panel-divider"></div><div class="sky-name">${esc(sky.name || '程序环境光')} ${sky.width ? `<span class="muted">${sky.width} × ${sky.height}</span>` : ''}</div><div class="button-row"><button id="load-hdr" class="accent">加载 HDR</button><button id="procedural-sky">程序天空</button></div><label class="check field"><span><input id="sky-enabled" type="checkbox" ${sky.enabled ? 'checked' : ''}> 启用天空照明</span></label><label class="check field"><span><input id="sky-visible" type="checkbox" ${sky.visible ? 'checked' : ''}> 显示天空背景</span></label>${[['intensity','天空强度',0,10,.01],['rotation','绕 Y 轴旋转 / °',-180,180,1],['blur','背景模糊',0,1,.01]].map(([key,label,min,max,step]) => `<label class="field">${label}<span class="value">${fmt(sky[key])}</span><input id="sky-${key}" type="range" min="${min}" max="${max}" step="${step}" value="${sky[key]}"></label>`).join('')}<p class="field-note">背景显示与材质照明独立。HDR 通过 PMREM 预过滤产生平滑的环境反射；大图会按浏览器预算缩小。</p>`;
  bindContinuous($('#background-color'),'背景颜色',input => engine.setBackground(input.value));
  bindContinuous($('#exposure'),'曝光',input => { engine.setExposure(number(input.value)); input.previousElementSibling.textContent = fmt(input.value); });
  $('#load-hdr').onclick = () => $('#hdr-file').click();
  $('#procedural-sky').onclick = () => action('程序天空',() => { engine.createProceduralSky(); message('已切换程序天空。'); });
  for (const key of ['enabled','visible']) $(`#sky-${key}`).onchange = event => action('天空设置',() => engine.setSky({[key]:event.target.checked}));
  for (const key of ['intensity','rotation','blur']) bindContinuous($(`#sky-${key}`),`天空 ${key}`,input => { engine.setSky({[key]:number(input.value)}); input.previousElementSibling.textContent = fmt(input.value); });
}

function renderShader(state) {
  ensureMaterial(state);
  $('#shader-material').innerHTML = options(state.materials,selectedMaterial);
  const material = state.materials.find(value => value.id === selectedMaterial);
  if (material?.id !== shaderEditorMaterial || !shaderDirty) {
    $('#shader-code').value = material?.shaderCode || shaderPresets.original;
    shaderEditorMaterial = material?.id;
    shaderDirty = false;
  }
}

function refresh(force = false) {
  const state = engine.getState();
  ensureMaterial(state);
  const selection = [...state.objects,...state.lights].find(value => value.id === state.selectedId);
  $('#selection-tag').textContent = selection ? `${selection.name} · ${state.lights.includes(selection) ? '灯光' : '模型'}` : '点击模型进行检查';
  $('#view-label').textContent = layers[state.layer] || state.layer;
  $('#render-layer').value = state.layer;
  const gizmo = state.gizmo || { enabled:true, mode:'translate' };
  $('#gizmo-toggle').setAttribute('aria-pressed',String(gizmo.enabled));
  document.querySelectorAll('[data-mode]').forEach(button => button.classList.toggle('active',button.dataset.mode === gizmo.mode));
  const typing = document.activeElement?.matches('input,select,textarea');
  if (force || !typing) {
    if (activeTab === 'scene') { renderTree(state); renderObjectInspector(state); }
    if (activeTab === 'materials') renderMaterials(state);
    if (activeTab === 'lights') renderLights(state);
    if (activeTab === 'sky') renderSky(state);
    if (activeTab === 'shader' && (force || !$('#shader-code').matches(':focus'))) renderShader(state);
  }
  renderTimeline();
  updateHistoryButtons();
}

function renderTimeline() {
  $('#play-toggle').textContent = timeline.playing ? 'Ⅱ 暂停' : '▶ 播放';
  $('#playhead').max = timeline.duration;
  $('#playhead').value = timeline.time;
  if (document.activeElement !== $('#animation-duration')) $('#animation-duration').value = fmt(timeline.duration);
  $('#loop-playback').checked = timeline.loop;
  $('#time-display').textContent = `${timeline.time.toFixed(3)} / ${timeline.duration.toFixed(3)} s`;
  const object = selectedObject();
  const keys = object ? timeline.getKeys(object) : [];
  $('#animation-selection').textContent = object ? `${object.name} · ${keys.length} 个关键帧` : '选择模型以记录位移、旋转和缩放';
  const ruler = $('#key-ruler');
  const currentSignature = JSON.stringify([object?.uuid,timeline.duration,keys.map(key => key.time)]);
  if (currentSignature !== rulerSignature) {
    rulerSignature = currentSignature;
    ruler.innerHTML = keys.map(key => `<button class="key-marker" data-key-time="${key.time}" style="left:${key.time/timeline.duration*100}%" title="${key.time.toFixed(3)} 秒" aria-label="定位 ${key.time.toFixed(3)} 秒关键帧"></button>`).join('')+'<span class="playhead-line"></span>';
    ruler.querySelectorAll('[data-key-time]').forEach(button => button.onclick = event => { event.stopPropagation(); finishEdit(); timeline.seek(number(button.dataset.keyTime),engine.scene); refresh(true); });
  }
  ruler.querySelectorAll('[data-key-time]').forEach(button => button.classList.toggle('current',Math.abs(number(button.dataset.keyTime)-timeline.time) < .001));
  const line = ruler.querySelector('.playhead-line');
  if (line) line.style.left = `${timeline.time/timeline.duration*100}%`;
}

function setKey() {
  if (!selectedObject()) { message('请先选择需要制作动画的模型。'); return; }
  action('记录关键帧',() => { timeline.time = Math.round(timeline.time*1000)/1000; timeline.setKey(selectedObject()); message(`已记录 ${selectedObject().name} 在 ${timeline.time.toFixed(3)} 秒的姿态。`); });
}
function deleteSelection() {
  if (!engine.selectedId) return;
  action('删除选择',() => { const id = engine.selectedId; const object = selectedObject(); if (object) timeline.removeObject(object); engine.remove(id); message('已删除，可使用 Ctrl+Z 撤销。'); });
}
async function importFiles(files) {
  if (!files?.length) return;
  await asyncAction('导入模型',async () => {
    const groups = await loadModelFiles(files);
    if (!groups.length) throw new Error('请选择 OBJ 或 FBX 模型，可同时选择 MTL 和贴图。');
    const warnings = [];
    for (const group of groups) {
      try { const id = engine.addObject(group,{ name:group.name, normalize:false }); engine.select(id); }
      catch (error) { disposeImportedModel(group); throw error; }
      warnings.push(...(group.userData.importWarnings || []));
    }
    engine.focus(engine.selectedId);
    const object = selectedInfo();
    selectedMaterial = object?.parts?.[0]?.materialId || selectedMaterial;
    message(`已导入 ${groups.length} 个模型${warnings.length ? `；${warnings.length} 条资源提示：${warnings.slice(0,3).join('；')}` : '，可在场景中选择和编辑。'}`,warnings.length > 0);
    activeTab = 'scene';
    document.querySelector('[data-tab="scene"]').click();
  });
}

// 浏览器下载由用户按钮触发，不向服务器上传模型、贴图或动画。
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}

document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => activateTab(button.dataset.tab));
document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => { engine.setGizmo(true,button.dataset.mode); refresh(true); canvas.focus(); });
$('#gizmo-toggle').onclick = () => { const state = engine.getState(); engine.setGizmo(!state.gizmo.enabled,state.gizmo.mode); refresh(true); canvas.focus(); };
$('#render-layer').onchange = event => { engine.setLayer(event.target.value); refresh(true); };
$('#focus-scene').onclick = () => engine.focus(engine.selectedId);
$('#viewport-fullscreen').onclick = async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await $('#viewport-wrap').requestFullscreen(); engine.resize(); } catch (error) { message('浏览器未允许全屏，请在博客 iframe 上启用 allowfullscreen。',true); } };
$('#create-primitive').onclick = () => action('创建基础几何体',() => { const id = engine.addPrimitive($('#primitive-kind').value); if (selectedMaterial) engine.assignMaterial(id,selectedMaterial); engine.select(id); engine.focus(id); message('已创建基础几何体。'); });
$('#import-model').onclick = () => $('#model-files').click();
$('#import-folder').onclick = () => $('#model-folder').click();
for (const id of ['model-files','model-folder']) $(`#${id}`).onchange = async event => { const files = [...event.target.files]; event.target.value = ''; await importFiles(files); };
$('#new-material').onclick = () => action('创建材质',() => { selectedMaterial = engine.createMaterial({name:`材质 ${engine.materials.size+1}`,color:'#63caba',metallic:0,roughness:.4,ao:1}); message('已创建 PBR 材质，可拖拽到模型。'); });
$('#create-light').onclick = () => action('添加灯光',() => { const type = $('#light-type').value; const id = engine.addLight(type,{position:[0,3,2],intensity:type === 'directional' ? 2 : 35,range:12,color:'#fff5e1',direction:[0,-1,0],angle:30,penumbra:.2}); engine.select(id); refresh(true); message('已创建灯光，视口线框显示它的位置和范围。'); });
$('#texture-file').onchange = async event => { const file = event.target.files[0]; event.target.value = ''; if (!file || !textureTarget) return; const target = {...textureTarget}; await asyncAction('加载贴图',async () => { await engine.loadTexture(target.id,target.slot,file); message(`已加载 ${file.name}`); }); };
$('#hdr-file').onchange = async event => { const file = event.target.files[0]; event.target.value = ''; if (!file) return; await asyncAction('加载 HDR 天空',async () => { await engine.loadHDR(file); message(`已加载 ${file.name}，可调整天空旋转和强度。`); }); };
$('#shader-material').onchange = event => { selectedMaterial = event.target.value; shaderDirty = false; renderShader(engine.getState()); };
$('#shader-code').oninput = () => { shaderDirty = true; };
$('#shader-preset').onchange = event => { $('#shader-code').value = shaderPresets[event.target.value]; shaderDirty = true; };
$('#shader-file-open').onclick = () => $('#shader-file').click();
$('#shader-file').onchange = async event => { const file = event.target.files[0]; event.target.value = ''; if (!file) return; if (file.size > 64*1024) { message('Shader 函数文件不得超过 64 KiB。',true); return; } $('#shader-code').value = await file.text(); shaderDirty = true; };
$('#shader-apply').onclick = () => {
  const code = $('#shader-code').value;
  $('#shader-log').hidden = true;
  shaderDirty = true;
  action('应用材质 Shader',() => { try { engine.applyShader(selectedMaterial,code); shaderDirty = false; message('GLSL ES 材质函数已编译并应用。'); } catch (error) { $('#shader-log').textContent = error.message; $('#shader-log').hidden = false; throw error; } });
};
$('#shader-reset').onclick = () => action('恢复材质 Shader',() => { engine.clearShader(selectedMaterial); shaderDirty = false; $('#shader-log').hidden = true; message('已恢复默认 PBR 材质。'); });
$('#play-toggle').onclick = () => { finishEdit(); if (!timeline.playing && timeline.time >= timeline.duration) timeline.seek(0,engine.scene); timeline.playing = !timeline.playing; refresh(true); };
$('#stop-playback').onclick = () => { finishEdit(); timeline.stop(engine.scene); refresh(true); };
$('#loop-playback').onchange = event => { timeline.loop = event.target.checked; };
bindContinuous($('#animation-duration'),'动画时长',input => { timeline.duration = Math.min(120,Math.max(.1,number(input.value))); });
$('#playhead').oninput = event => { finishEdit(); timeline.seek(number(event.target.value),engine.scene); requestRefresh(); };
$('#key-ruler').onclick = event => { if (event.target.closest('[data-key-time]')) return; const bounds = event.currentTarget.getBoundingClientRect(); timeline.seek(THREE.MathUtils.clamp((event.clientX-bounds.left)/bounds.width,0,1)*timeline.duration,engine.scene); refresh(true); };
$('#set-keyframe').onclick = setKey;
$('#delete-keyframe').onclick = () => action('删除关键帧',() => { if (!selectedObject()) throw new Error('请先选择模型。'); const removed = timeline.deleteKey(selectedObject()); message(removed ? '已删除当前时间的关键帧。' : '当前时间没有关键帧，请先点击菱形定位。'); });
$('#export-animation').onclick = () => { download(new Blob([JSON.stringify(timeline.exportTimeline(),null,2)],{type:'application/json'}),'render-inspector-animation.json'); message('已导出关键帧数据。此文件不包含模型和贴图。'); };
$('#undo').onclick = undo; $('#redo').onclick = redo;
$('#help-open').onclick = () => $('#help-dialog').showModal();
$('#help-close').onclick = () => $('#help-dialog').close();
$('#help-dialog').onclick = event => { if (event.target === $('#help-dialog')) $('#help-dialog').close(); };
$('#capture-image').onclick = () => { try { engine.render(); canvas.toBlob(blob => { if (blob) { download(blob,'render-inspector.png'); message('已保存当前视口图片。'); } },'image/png'); } catch (error) { message(error.message,true); } };

let dragCounter = 0;
$('#viewport-wrap').addEventListener('dragenter',event => { if (busy) return; event.preventDefault(); dragCounter++; $('#drop-hint').hidden = false; });
$('#viewport-wrap').addEventListener('dragleave',() => { if (--dragCounter <= 0) { dragCounter = 0; $('#drop-hint').hidden = true; } });
$('#viewport-wrap').addEventListener('dragover',event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
$('#viewport-wrap').addEventListener('drop',event => {
  event.preventDefault(); dragCounter = 0; $('#drop-hint').hidden = true;
  const material = event.dataTransfer.getData('application/x-render-material');
  if (material) {
    action('拖拽赋予材质',() => {
      const payload = JSON.parse(material);
      if (payload.revision !== revision || !engine.materials.has(payload.id)) throw new Error('材质列表已变化，请重新拖拽。');
      const hit = engine.getPick(event.clientX,event.clientY);
      if (!hit || !engine.getObject(hit.id)) throw new Error('请把材质拖到可见模型表面。');
      engine.assignMaterial(hit.id,payload.id); engine.select(hit.id); selectedMaterial = payload.id; message('已将材质赋予模型。');
    });
  } else importFiles([...event.dataTransfer.files]);
});

document.addEventListener('keydown',event => {
  if ($('#help-dialog').open || busy || event.isComposing) return;
  if (event.target.closest('input,textarea,select,[contenteditable=true],.blog-header')) return;
  if (engine.transform?.dragging) return;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z' || key === 'y') { event.preventDefault(); key === 'y' || event.shiftKey ? redo() : undo(); }
    return;
  }
  if (key === 'delete' || key === 'backspace') { event.preventDefault(); deleteSelection(); }
  if (key === 'enter' || key === 'k') { event.preventDefault(); setKey(); }
  if (['1','2','3'].includes(key)) { engine.setGizmo(true,{1:'translate',2:'rotate',3:'scale'}[key]); refresh(true); }
  if (key === 'g') { const state = engine.getState(); engine.setGizmo(!state.gizmo.enabled,state.gizmo.mode); refresh(true); }
  if (key === 'f') { event.preventDefault(); engine.focus(engine.selectedId); }
  if (key === ' ') { event.preventDefault(); $('#play-toggle').click(); }
  if (key === '?') $('#help-dialog').showModal();
});
engine.addEventListener('selection',() => {
  if (restoring) return;
  finishEdit();
  const state = engine.getState(), item = selectedInfo(state);
  if (item) selectedMaterial = item.parts?.[state.selectedPartIndex ?? 0]?.materialId || selectedMaterial;
  requestRefresh();
});
engine.addEventListener('change',requestRefresh);
engine.addEventListener('transformstart',() => beginEdit('操纵器变换'));
engine.addEventListener('transformend',() => { finishEdit(); refresh(true); });
engine.addEventListener('error',event => message(event.detail?.message || event.detail || '渲染错误',true));
document.addEventListener('visibilitychange',() => { if (document.hidden) { timeline.playing = false; finishEdit(); renderTimeline(); } });

// 默认演示不请求任何远程模型或纹理，便于直接嵌入博客并快速进入可交互状态。
if (!engine.objects.size) {
  const copper = engine.createMaterial({name:'铜',color:'#bd8151',metallic:1,roughness:.24,ao:1});
  const ceramic = engine.createMaterial({name:'青色陶瓷',color:'#27bfc9',metallic:0,roughness:.24,ao:1});
  const ground = engine.createMaterial({name:'参考地面',color:'#637d92',metallic:0,roughness:.85,ao:1});
  const left = engine.addPrimitive('sphere','铜球'); engine.assignMaterial(left,copper); engine.updateTransform(left,{position:[-1.3,.9,0],scale:[.9,.9,.9]});
  const right = engine.addPrimitive('sphere','陶瓷球'); engine.assignMaterial(right,ceramic); engine.updateTransform(right,{position:[1.2,.8,0],scale:[.8,.8,.8]});
  const floor = engine.addPrimitive('plane','参考地面'); engine.assignMaterial(floor,ground); engine.updateTransform(floor,{position:[0,-.015,0],scale:[7,7,7]});
  engine.getObject(floor).userData.referenceFloor = true;
  engine.addLight('point',{name:'主光',color:'#ffe3b2',intensity:80,range:18,position:[-3,4,4]});
  engine.addLight('point',{name:'冷色补光',color:'#a4e4ff',intensity:55,range:16,position:[4,3,1]});
  engine.addLight('directional',{name:'轮廓光',color:'#e6f5ff',intensity:1.6,position:[-2,4,-3],direction:[.4,-1,.3]});
  engine.setSky({enabled:true,visible:false,intensity:.8,rotation:0,blur:.25});
  const object = engine.getObject(right);
  timeline.setKey(object,0);
  engine.updateTransform(right,{position:[1.2,1.5,0],rotation:[0,120,0],scale:[.9,.9,.9]}); timeline.setKey(object,2);
  engine.updateTransform(right,{position:[1.2,.8,0],rotation:[0,240,0],scale:[.8,.8,.8]}); timeline.setKey(object,4);
  timeline.seek(0,engine.scene);
  engine.select(right); selectedMaterial = ceramic; engine.focus();
}

history = []; historyCursor = 0; edit = null;
engine.setGizmo(true,'translate');
refresh(true);
$('#shader-code').value = shaderPresets.original;
$('#boot').hidden = true;
message('准备就绪。点击模型、拖动枢轴，或导入自己的 OBJ / FBX。');

// 检查入口用于交互调试与浏览器回归；不触发网络和持久化写入。
window.engineDemo = Object.freeze({engine,timeline,getState:() => engine.getState(),undo,redo,importFiles,setKey,history:() => ({undo:historyCursor,redo:history.length-historyCursor})});
let previous = performance.now(), lastUI = 0, frames = 0, fpsStart = previous;
function frame(now) {
  requestAnimationFrame(frame);
  const delta = Math.min(.1,Math.max(0,(now-previous)/1000)); previous = now;
  if (document.hidden) return;
  timeline.update(delta,engine.scene);
  engine.render();
  if (now-lastUI > 100) {
    renderTimeline();
    // 动画直接更新 Three.js 变换，数值检查器同步显示，但不打断正在输入的字段。
    if (activeTab === 'scene' && selectedObject() && !document.activeElement?.matches('input,select,textarea')) {
      const transform = engine.getTransform(engine.selectedId);
      $('#object-inspector').querySelectorAll('[data-vector]').forEach(input => {
        const values = transform[input.dataset.vector];
        if (values) input.value = fmt(values[number(input.dataset.axis)]);
      });
    }
    lastUI = now;
  }
  frames++;
  if (now-fpsStart > 1000) {
    const info = engine.renderer.info.render;
    $('#render-stats').textContent = `${info.triangles.toLocaleString()} tris · ${Math.round(frames*1000/(now-fpsStart))} FPS`;
    frames = 0; fpsStart = now;
  }
}
requestAnimationFrame(frame);
window.addEventListener('pagehide',event => { timeline.playing = false; if (!event.persisted) engine.dispose(); });
