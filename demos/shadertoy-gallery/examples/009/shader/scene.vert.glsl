#version 330 core

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aMaterial;
layout(location = 4) in vec3 aRoot;
layout(location = 5) in float aScale;
layout(location = 6) in vec2 aAngleSeed;

uniform mat4 uViewProjection;
uniform bool uInstanced;
uniform float iTime;
uniform float uWind;
uniform float uDensity;

out vec3 vPosition;
out vec3 vNormal;
out vec3 vColor;
flat out int vMaterial;

const int petalMaterial = 4; // Matches the enum in scene.h.

void main()
{
    vPosition = aPosition;
    vNormal = aNormal;
    vColor = aColor;
    vMaterial = int(aMaterial);
    if (uInstanced)
    {
        if (aAngleSeed.y > uDensity)
        {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
        }
        float angle = aAngleSeed.x;
        mat2 rotation = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
        vPosition.xz = rotation * vPosition.xz;
        vNormal.xz = rotation * vNormal.xz;

        float phase = dot(aRoot.xz, vec2(0.67, 0.41));
        float gust = sin(1.50 * iTime + phase) + 0.38 * sin(2.92 * iTime + 1.83 * phase + angle);
        vec2 bend = vec2(0.54, 0.26) * (0.23 + gust) * uWind;
        vPosition.xz += bend * aPosition.y * aPosition.y;
        vNormal.y -= 2.0 * aPosition.y * dot(vNormal.xz, bend);
        vPosition = aRoot + aScale * vPosition;
        float seed = fract(19.37 * aAngleSeed.y);
        vColor *= mix(0.68, 1.27, seed);
        if (vMaterial == petalMaterial)
            vColor *= mix(vec3(0.68, 0.88, 1.03), vec3(1.36, 1.05, 0.94), seed);
    }
    gl_Position = uViewProjection * vec4(vPosition, 1.0);
}
