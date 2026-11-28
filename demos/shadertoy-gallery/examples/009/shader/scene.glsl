#version 330 core

uniform vec3 uEye;
uniform vec3 uSunDirection;
uniform float uSunlight;
uniform float uHaze;
uniform float uFlowers;
uniform mat4 uLightProjection;
uniform sampler2DShadow uShadow;

in vec3 vPosition;
in vec3 vNormal;
in vec3 vColor;
flat in int vMaterial;
layout(location = 0) out vec4 outColor;

// Material IDs match the enum in scene.h.
const int groundMaterial = 0;
const int barkMaterial = 1;
const int foliageMaterial = 2;
const int bladeMaterial = 3;

float hash(vec3 p)
{
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
}

float noise(vec3 p)
{
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec4 low = vec4(hash(i), hash(i + vec3(1, 0, 0)), hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)));
    vec4 high = vec4(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)),
                    hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)));
    vec4 v = mix(low, high, f.z);
    return mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y);
}

float sunVisibility(vec3 p, vec3 n)
{
    vec4 clip = uLightProjection * vec4(p + n * 0.042, 1.0);
    vec3 uv = clip.xyz * (0.5 / clip.w) + 0.5;
    vec2 texel = 1.25 / vec2(textureSize(uShadow, 0));
    uv.z -= 0.00052;
    float sum = texture(uShadow, uv + vec3(texel * vec2(-0.76, -0.45), 0.0));
    sum += texture(uShadow, uv + vec3(texel * vec2(0.45, -0.76), 0.0));
    sum += texture(uShadow, uv + vec3(texel * vec2(-0.45, 0.76), 0.0));
    sum += texture(uShadow, uv + vec3(texel * vec2(0.76, 0.45), 0.0));
    return 0.25 * sum;
}

float blossomCover(vec3 p)
{
    float depth = -p.z;
    float center = -14.0 + 0.102 * depth + 2.7 * sin(0.097 * depth)
                 - 8.0 * (1.0 - smoothstep(0.0, 15.0, depth));
    float gap = smoothstep(3.2, 8.0, abs(p.x - center));
    float patches = 0.80 + 0.13 * sin(0.71 * p.x + 0.44 * depth) * sin(0.58 * depth - 0.29 * p.x);
    return uFlowers * (0.08 + 0.92 * gap) * patches;
}

vec3 meadowColor(vec3 p, float distanceToEye)
{
    vec3 horizontal = vec3(p.x, p.z, 5.8);
    float patches = noise(horizontal * 0.91);
    float blades = noise(horizontal * vec3(35.0, 19.0, 1.0));
    float detail = noise(horizontal * vec3(61.0, 43.0, 1.0));
    vec3 green = mix(vec3(0.026, 0.075, 0.010), vec3(0.100, 0.225, 0.023), patches);
    green *= 0.49 + 0.70 * blades + 0.35 * detail;

    float cover = blossomCover(p);
    float flowers = noise(horizontal * 15.0) + 0.28 * noise(horizontal * 4.7);
    float field = smoothstep(0.65, 0.81, flowers + 0.31 * cover);
    float distant = smoothstep(13.0, 34.0, distanceToEye);
    vec3 blue = mix(vec3(0.054, 0.044, 0.32), vec3(0.177, 0.156, 0.67), detail);
    return mix(green, blue, cover * mix(0.20 * field, 0.78 + 0.22 * field, distant));
}

void main()
{
    vec3 p = vPosition;
    vec3 n = normalize(vNormal);
    vec3 toEye = uEye - p;
    float distanceToEye = length(toEye);
    float visibility = sunVisibility(p, n);
    float direct = max(0.0, dot(n, uSunDirection));
    float sky = 0.55 + 0.45 * n.y;
    vec3 surface = vColor;
    vec3 sunlight = mix(vec3(1.0, 0.92, 0.79), vec3(1.53, 1.11, 0.42), uSunlight);
    vec3 ambient = vec3(0.44, 0.51, 0.69) * sky;

    if (vMaterial == groundMaterial)
    {
        surface = meadowColor(p, distanceToEye);
        ambient = vec3(0.54, 0.61, 0.83);
        visibility = 0.20 + 0.80 * visibility;
    }
    else if (vMaterial == barkMaterial)
    {
        float roughness = noise(p * vec3(38.0, 2.7, 38.0));
        surface *= 0.57 + 0.82 * roughness;
        ambient = vec3(0.46, 0.44, 0.50) * (0.74 + 0.26 * n.y);
    }
    else if (vMaterial == foliageMaterial)
    {
        float clusters = noise(p * 7.1);
        float leaves = noise(p * 33.0);
        float gaps = smoothstep(0.13, 0.66, clusters * 0.65 + leaves * 0.35);
        surface *= 0.29 + 1.09 * gaps + 0.80 * smoothstep(0.55, 0.86, leaves);
        vec3 slopes = vec3(leaves - 0.5, clusters - 0.5, noise(p * 20.0) - 0.5);
        direct = max(0.0, dot(normalize(n + 1.48 * slopes), uSunDirection));
        float rim = pow(1.0 - abs(dot(n, toEye / distanceToEye)), 2.0);
        direct += (0.19 + 0.38 * rim) * smoothstep(-0.1, 0.83, n.y + leaves * 0.53);
        ambient = vec3(0.30, 0.40, 0.42) * (0.63 + n.y * 0.30 + gaps * 0.20);
        // Light transmitted by the upper leaves warms the edge of the near crown.
        float nearCrown = 1.0 - smoothstep(2.3, 5.2, abs(p.z + 13.4));
        nearCrown *= max(1.0 - smoothstep(2.1, 4.9, abs(p.x + 7.35)), smoothstep(14.0, 17.0, -p.x));
        float upper = smoothstep(3.4, 8.3, p.y) * (0.39 + 0.61 * smoothstep(0.15, 0.70, gaps));
        float highCanopy = smoothstep(10.0, 17.6, p.y) * smoothstep(0.12, 0.87, n.y);
        ambient += uSunlight * vec3(2.64, 1.43, 0.13)
                 * (nearCrown * upper * (0.31 + 0.69 * smoothstep(-0.70, 0.82, n.y + rim * 0.42))
                    + 0.57 * highCanopy * gaps);
        visibility = 0.18 + 0.82 * visibility;
    }
    else if (vMaterial == bladeMaterial)
    {
        ambient = vec3(0.41, 0.61, 0.60);
        direct = 0.24 + 0.76 * abs(dot(n, uSunDirection));
        sunlight += vec3(0.11, 0.12, 0.0);
    }
    else
    {
        float transmitted = 0.22 * (1.0 - abs(dot(n, toEye / distanceToEye)));
        ambient = vec3(0.74, 0.72, 0.98) + transmitted * vec3(0.99, 0.87, 1.0);
        sunlight = mix(sunlight, vec3(0.84, 0.73, 1.04), 0.76);
        direct = 0.44 + 0.56 * abs(dot(n, uSunDirection));
    }

    vec3 color = surface * (ambient + sunlight * direct * visibility * (0.70 + 0.58 * uSunlight));
    float haze = 1.0 - exp(-0.00020 * uHaze * max(0.0, distanceToEye - 10.0) * distanceToEye);
    float across = (p.x + 4.0) / 34.0;
    float litAir = exp(-across * across) * smoothstep(1.0, 17.0, p.y);
    vec3 air = mix(vec3(0.16, 0.18, 0.22), vec3(0.81, 0.49, 0.21), litAir * (0.45 + 0.55 * uSunlight));
    outColor = vec4(mix(color, air, min(haze * (0.28 + 0.62 * litAir), 0.86)), 1.0);
}
