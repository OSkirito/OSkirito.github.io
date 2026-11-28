// 展示元数据独立于原示例；所有原始文件由构建工具逐字节复制并记录 SHA-256。
export const examples = [
  {id:'001',title:'反射盒体与双色照明',subtitle:'Reflection study',pipeline:'Image',description:'射线步进、反射和两种颜色的光照组合。画面完全由片元着色器生成。',interaction:'自动动画；可暂停、定位时间和调整渲染质量。',cap:960},
  {id:'002',title:'分形穿行',subtitle:'Fractal passage',pipeline:'Image',description:'在重复折叠的三维分形空间中移动，以距离估计构建连续的穿行画面。',interaction:'自动动画；时间沿用原生示例的 1 秒偏移。',cap:960},
  {id:'003',title:'Seascape 海面',subtitle:'Procedural ocean',pipeline:'Image',description:'多层噪声塑造海浪，结合海面反射、折射、天空与远景。',interaction:'在视口中上下移动鼠标改变镜头。',cap:960},
  {id:'004',title:'双旋涡与闪电分割',subtitle:'Three-pass comparison',pipeline:'Noise → A → B → Image',description:'本地生成噪声，经两个浮点缓冲构建旋涡，再以闪电边界比较不同阶段。',interaction:'左右移动鼠标调整分割线；不需要按住鼠标。',cap:960},
  {id:'006',title:'SDF 基元',subtitle:'Signed distance functions',pipeline:'Image',description:'以有符号距离函数描述多种几何体，展示射线步进、法线、阴影与环境遮蔽。',interaction:'按住鼠标左键左右拖动，调整环绕视角。',cap:960},
  {id:'007',title:'Mountainous 山地',subtitle:'Terrain · volume · cubemap',pipeline:'A + Cube + Volume → Image',description:'预计算地形及导数、立方体岩石纹理与三维体积噪声，再生成山地景观。首次加载需要完成纹理预计算。',interaction:'按住鼠标左键左右拖动，改变观察方向。',cap:800},
  {id:'008',title:'Meridian 城市中轴',subtitle:'Procedural city',pipeline:'A → Image / FXAA',description:'沿坡道延伸的车道、电车、楼宇、街树和人行天桥，全场景由着色器生成。',interaction:'可调整太阳高度，并切换车流、行人和镜头漂移。',cap:800},
  {id:'009',title:'Bluebell Wood 蓝铃花林',subtitle:'Procedural geometry',pipeline:'Shadow → HDR scene → Image',description:'使用程序化坡地、树木、实例化蓝铃花和草叶，结合树影、暖色逆光与雾。',interaction:'调整阳光、雾、花朵密度与风力；可暂停观察静帧。',cap:960},
];

export const defaults = {
  '008': {sunElevation:8.5,traffic:true,pedestrians:true,drift:true},
  '009': {sunlight:.92,haze:.88,flowers:1,wind:.36},
};
