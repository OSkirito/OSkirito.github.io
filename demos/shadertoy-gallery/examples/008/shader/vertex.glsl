#version 330 core

// Buffer A 和 Image 共用一个覆盖整个视口的三角形。三个顶点直接使用裁剪空间坐标。
// 两条边延伸到裁剪区外，光栅化后覆盖整张画面，片段着色器通过 gl_FragCoord 获取像素坐标。
const vec2 positions[3] = vec2[](
    vec2(-1.0, -1.0),
    vec2( 3.0, -1.0),
    vec2(-1.0,  3.0)
);

// 由 gl_VertexID 选择顶点，因此 C++ 端只需绑定 VAO，无需上传顶点数据。
void main()
{
    gl_Position = vec4(positions[gl_VertexID], 0.0, 1.0);
}
