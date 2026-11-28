// Not used the volume texture before, the basic cloud structure is a layered perlin noise.

uniform int uLayer;
out vec4 outColor;

#define ANG2 .64
#define ANG3  .77

const mat2 rotMat = mat2(cos(ANG2), sin(ANG3), -sin(ANG3), cos(ANG2))*2.;

//--------------------------------------------------------------------------------------------------
void mainVolume( out vec4 fragColor, in vec3 pos )
{
if (iFrame > 1) discard;

    vec3 p = pos *.035;

    float s = .0, a = 1.5;
    for( int k = ZERO; k < 6; k++)
    {
        p+=vec3(4.3,.4,2.8);
        s += (pnoise(p)) * a;
        a *= 0.5;
        p.xz *= rotMat;
     
    }

    float b = length(pos-64.);
    // Edge cases a bad idea as the texture does not repeat properly, oh well.
    // Good to add a break for the clouds? I don't know.
    s *= 1.0 - smoothstep(54.0, 64.0, b);

    s = pow(clamp(s, 0.0, 1.0), 2.0);
    fragColor = vec4(clamp(s,0.0,1.0), 0.0, 0.0, 0.0);
}

void main()
{
    mainVolume(outColor, vec3(gl_FragCoord.xy, float(uLayer) + 0.5));
}
