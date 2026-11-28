#version 330 core

uniform vec3 iResolution;
uniform float uSunlight;

layout(location = 0) out vec4 outColor;

// The canopy hides the light source. Only its broad glow is visible in the hazy sky.
void mainImage(out vec4 color, vec2 pixel)
{
    vec2 uv = pixel / iResolution.xy;
    vec2 away = (uv - vec2(0.52, 1.06)) * vec2(iResolution.x / iResolution.y, 1.0);
    float glow = exp(-3.8 * dot(away, away));
    vec3 sky = mix(vec3(0.68, 0.58, 0.48), vec3(0.59, 0.53, 0.49), uv.y);
    sky += uSunlight * glow * vec3(0.67, 0.40, 0.18);
    color = vec4(sky, 1.0);
}

void main()
{
    mainImage(outColor, gl_FragCoord.xy);
}
