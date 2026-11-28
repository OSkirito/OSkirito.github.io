#version 330 core

uniform vec3 iResolution;
uniform sampler2D iChannel0;
uniform float uSunlight;

layout(location = 0) out vec4 outColor;

void mainImage(out vec4 color, vec2 pixel)
{
    vec2 uv = pixel / iResolution.xy;
    vec3 hdr = texture(iChannel0, uv).rgb;
    // A soft warm veil over the upper canopy, followed by the display transfer curve.
    vec2 d = (uv - vec2(0.56, 1.02)) * vec2(1.75, 1.0);
    float glow = exp(-13.0 * dot(d, d));
    hdr += glow * uSunlight * vec3(0.17, 0.092, 0.031);
    hdr *= 1.04 - 0.17 * dot(uv - 0.5, uv - 0.5);
    vec3 mapped = hdr / (1.0 + 0.58 * hdr);
    vec3 rgb = mix(mapped * 12.92, 1.055 * pow(mapped, vec3(1.0 / 2.4)) - 0.055,
                   step(vec3(0.0031308), mapped));
    color = vec4(rgb, 1.0);
}

void main()
{
    mainImage(outColor, gl_FragCoord.xy);
}
