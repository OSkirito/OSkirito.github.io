import * as THREE from './vendor/three.module.js';

const KEY_EPSILON = 0.0001;

function objectId(object) {
  const id = typeof object === 'string' ? object : object?.uuid;
  if (typeof id !== 'string' || !id) throw new Error('关键帧需要有效的物体 UUID。');
  return id;
}

function finiteArray(value, length, label) {
  if (!Array.isArray(value) || value.length !== length || !value.every(Number.isFinite)) {
    throw new Error(`${label} 数据无效。`);
  }
  return [...value];
}

function copyKey(key) {
  return {
    time: key.time,
    position: [...key.position],
    quaternion: [...key.quaternion],
    scale: [...key.scale],
  };
}

// 关键帧只保存外层物体的局部 TRS，导入模型内部的节点层级保持各自的原始变换。
export class Timeline {
  constructor({ duration = 4, loop = true } = {}) {
    this.tracks = new Map();
    this._duration = 4;
    this.duration = duration;
    this.time = 0;
    this.playing = false;
    this.loop = Boolean(loop);
  }

  get duration() {
    return this._duration;
  }

  set duration(value) {
    if (!Number.isFinite(value) || value < 0.1) throw new Error('动画时长至少为 0.1 秒。');
    let lastKey = 0;
    for (const keys of this.tracks.values()) {
      if (keys.length) lastKey = Math.max(lastKey, keys[keys.length - 1].time);
    }
    this._duration = Math.max(value, lastKey);
    if (Number.isFinite(this.time)) this.time = Math.min(this.time, this._duration);
  }

  setDuration(value) {
    this.duration = value;
    return this.duration;
  }

  getKeys(object) {
    return (this.tracks.get(objectId(object)) || []).map(copyKey);
  }

  // 同一时刻重复插帧替换原姿态，避免鼠标与快捷键同时触发时产生重叠关键帧。
  setKey(object, time = this.time) {
    const id = objectId(object);
    if (!object?.isObject3D || !Number.isFinite(time) || time < 0) {
      throw new Error('请先选择物体，并使用有效的关键帧时间。');
    }
    const key = {
      time,
      position: object.position.toArray(),
      quaternion: object.quaternion.toArray(),
      scale: object.scale.toArray(),
    };
    if (![...key.position, ...key.quaternion, ...key.scale].every(Number.isFinite)) {
      throw new Error('物体变换包含无效数值。');
    }
    const keys = this.tracks.get(id) || [];
    const index = keys.findIndex(existing => Math.abs(existing.time - time) < KEY_EPSILON);
    if (index < 0) keys.push(key);
    else keys[index] = key;
    keys.sort((left, right) => left.time - right.time);
    this.tracks.set(id, keys);
    this._duration = Math.max(this.duration, time);
    this.time = time;
    this.playing = false;
    return copyKey(key);
  }

  deleteKey(object, time = this.time) {
    if (!Number.isFinite(time)) throw new Error('关键帧时间无效。');
    const id = objectId(object);
    const keys = this.tracks.get(id);
    if (!keys) return false;
    const index = keys.findIndex(key => Math.abs(key.time - time) < KEY_EPSILON);
    if (index < 0) return false;
    keys.splice(index, 1);
    if (!keys.length) this.tracks.delete(id);
    this.playing = false;
    return true;
  }

  removeObject(object) {
    return this.tracks.delete(objectId(object));
  }

  // 不存在的对象轨道暂时忽略，便于场景与时间轴在同一次撤销中按顺序恢复。
  apply(time, scene) {
    for (const [uuid, keys] of this.tracks) {
      let object = scene?.getObjectByProperty?.('uuid', uuid);
      if (!object && scene?.objects instanceof Map) {
        object = scene.objects.get(uuid);
      }
      if (!object || !keys.length) continue;
      let left = keys[0];
      let right = keys[keys.length - 1];
      if (time <= left.time) right = left;
      else if (time >= right.time) left = right;
      else {
        const index = keys.findIndex(key => key.time >= time);
        left = keys[index - 1];
        right = keys[index];
      }
      const amount = left === right ? 0 : (time - left.time) / (right.time - left.time);
      object.position.fromArray(left.position).lerp(new THREE.Vector3().fromArray(right.position), amount);
      object.scale.fromArray(left.scale).lerp(new THREE.Vector3().fromArray(right.scale), amount);
      // Quaternion.slerp 自动选择最短旋转路径，避免欧拉角在 360 度边界跳变。
      object.quaternion.fromArray(left.quaternion).slerp(new THREE.Quaternion().fromArray(right.quaternion), amount);
      object.updateMatrix();
      object.updateMatrixWorld(true);
    }
  }

  seek(time, scene) {
    if (!Number.isFinite(time)) throw new Error('时间轴位置无效。');
    this.time = THREE.MathUtils.clamp(time, 0, this.duration);
    this.playing = false;
    this.apply(this.time, scene);
    return this.time;
  }

  update(delta, scene) {
    if (!this.playing || !Number.isFinite(delta) || delta <= 0) return false;
    const next = this.time + delta;
    if (next >= this.duration) {
      this.time = this.loop ? next % this.duration : this.duration;
      if (!this.loop) this.playing = false;
    } else {
      this.time = next;
    }
    this.apply(this.time, scene);
    return true;
  }

  stop(scene) {
    return this.seek(0, scene);
  }

  clear() {
    this.tracks.clear();
    this.time = 0;
    this.playing = false;
  }

  // 历史快照只包含普通 JSON 数据，修改快照不会反向修改正在使用的关键帧。
  exportTimeline() {
    return {
      version: 1,
      duration: this.duration,
      time: this.time,
      loop: this.loop,
      tracks: [...this.tracks].map(([uuid, keys]) => ({ uuid, keys: keys.map(copyKey) })),
    };
  }

  // 完成全部校验后一次替换状态，损坏的快照不会破坏当前动画或正在编辑的场景。
  importTimeline(snapshot) {
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.tracks) ||
        !Number.isFinite(snapshot.duration) || snapshot.duration < 0.1 ||
        !Number.isFinite(snapshot.time) || typeof snapshot.loop !== 'boolean') {
      throw new Error('时间轴快照格式无效。');
    }
    const tracks = new Map();
    let lastKey = 0;
    for (const track of snapshot.tracks) {
      const uuid = objectId(track?.uuid);
      if (tracks.has(uuid) || !Array.isArray(track.keys)) throw new Error('关键帧轨道重复或无效。');
      const keys = track.keys.map(key => {
        if (!Number.isFinite(key.time) || key.time < 0) throw new Error('关键帧时间无效。');
        const quaternion = new THREE.Quaternion().fromArray(finiteArray(key.quaternion, 4, '旋转'));
        if (quaternion.lengthSq() < 1e-12) throw new Error('关键帧旋转四元数无效。');
        return {
          time: key.time,
          position: finiteArray(key.position, 3, '位置'),
          quaternion: quaternion.normalize().toArray(),
          scale: finiteArray(key.scale, 3, '缩放'),
        };
      }).sort((left, right) => left.time - right.time);
      for (let index = 1; index < keys.length; index++) {
        if (keys[index].time - keys[index - 1].time < KEY_EPSILON) {
          throw new Error('同一时刻包含重复关键帧。');
        }
      }
      if (keys.length) {
        lastKey = Math.max(lastKey, keys[keys.length - 1].time);
        tracks.set(uuid, keys);
      }
    }
    this.tracks = tracks;
    this._duration = Math.max(snapshot.duration, lastKey);
    this.time = THREE.MathUtils.clamp(snapshot.time, 0, this.duration);
    this.loop = snapshot.loop;
    this.playing = false;
    return this;
  }
}

export function exportTimeline(timeline) {
  return timeline.exportTimeline();
}
