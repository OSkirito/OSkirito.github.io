#version 330 core
out vec4 FragColor;

uniform vec2 iResolution;
uniform float iTime;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform vec4 iMouse;

#define NOISE_SCALE 6.0      // The crackling intensity of lightning (greater intensity indicates greater detail)
#define NOISE_SPEED 5.0      // The speed at which lightning moves
#define SPLIT_INTENSITY 0.02 // The range in which lightning deviates from a straight path
#define GLOW_WIDTH 0.001     // Basic thickness of the lightning-line

// color of lightning-line
const vec3 BOLT_COLOR = vec3(0.8, 0.9, 1.0);

float hash(float n) 
{
    return fract(sin(n) * 43758.5453123);
}

float noise(vec2 x) 
{
    vec2 p = floor(x);
    vec2 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    float n = p.x + p.y * 57.0;
    
    return mix(mix(hash(n + 0.0), hash(n + 1.0), f.x),
               mix(hash(n + 57.0), hash(n + 58.0), f.x), f.y);
}

float fbm(vec2 p) 
{
    float f = 0.0;
    float w = 0.5;
    for (int i = 0; i < 5; i++) 
    {
        f += w * noise(p);
        p *= 2.0;
        w *= 0.5;
    }
    
    return f;
}

void main() 
{
    vec2 fragCoord = gl_FragCoord.xy;
    vec2 uv = fragCoord / iResolution.xy;
    vec4 color = vec4(0);
    float splitPos = 0.5;
    
    if (iMouse.x > 1.0) 
        splitPos = iMouse.x / iResolution.x;  

    // lightning-line settings
    vec2 noiseUV = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
    float noiseTime = iTime * NOISE_SPEED;
    float displacement = fbm(noiseUV * NOISE_SCALE + 
    vec2(noiseTime, noiseTime * 0.5));
    displacement = (displacement - 0.5) * 2.0;
    float baseDistX = (fragCoord.x / iResolution.x) - splitPos;
    float dist = baseDistX + displacement * SPLIT_INTENSITY;
    
    if(dist < 0.0)
        color = texture(iChannel0, uv);    
    else
        color = texture(iChannel1, uv);    

    // Adding lightning-line color
    float glow = GLOW_WIDTH / abs(dist);
    glow = pow(clamp(glow, 0.0, 1.0), 1.2);
    glow *= (0.8 + 0.2 * sin(iTime * 20.0));
    color.rgb += BOLT_COLOR * glow * 4.0;
    
    FragColor = color;
}
