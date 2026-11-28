#version 330 core

uniform vec3 iResolution;
uniform sampler2D iChannel0;
out vec4 outColor;

float luma(vec3 color)
{
    return dot(color, vec3(0.299, 0.587, 0.114));
}

// Filter along the estimated edge. Keep high-frequency facade detail on flat regions.
void mainImage(out vec4 color, in vec2 pixel)
{
    vec2 texel = 1.0 / iResolution.xy;
    vec2 uv = pixel * texel;
    vec3 center = texture(iChannel0, uv).rgb;
    float middle = luma(center);
    float nw = luma(texture(iChannel0, uv + texel * vec2(-1, 1)).rgb);
    float ne = luma(texture(iChannel0, uv + texel * vec2(1, 1)).rgb);
    float sw = luma(texture(iChannel0, uv + texel * vec2(-1, -1)).rgb);
    float se = luma(texture(iChannel0, uv + texel * vec2(1, -1)).rgb);
    float low = min(middle, min(min(nw, ne), min(sw, se)));
    float high = max(middle, max(max(nw, ne), max(sw, se)));
    if (high - low > max(0.035, high * 0.12))
    {
        vec2 direction = vec2(sw + se - nw - ne, nw + sw - ne - se);
        float scale = min(abs(direction.x), abs(direction.y))
                    + max(0.008, (nw + ne + sw + se) * 0.025);
        direction = clamp(direction / scale, vec2(-7.0), vec2(7.0)) * texel;
        vec3 inner = 0.5 * (texture(iChannel0, uv - direction / 6.0).rgb
                          + texture(iChannel0, uv + direction / 6.0).rgb);
        vec3 outer = 0.5 * inner + 0.25 * (texture(iChannel0, uv - direction * 0.5).rgb
                                         + texture(iChannel0, uv + direction * 0.5).rgb);
        float outerLuma = luma(outer);
        center = outerLuma < low || outerLuma > high ? inner : outer;
    }
    float vignette = 1.0 - 0.18 * smoothstep(0.24, 0.76, length(uv - 0.5));
    color = vec4(center * vignette, 1.0);
}

void main()
{
    mainImage(outColor, gl_FragCoord.xy);
}
