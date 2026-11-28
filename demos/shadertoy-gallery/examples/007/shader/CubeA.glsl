// Thee rock distance field... from here:
 
// Own World: https://www.shadertoy.com/view/Nscfzf
// If I can render a world quickly with this, then smaller rocks are possible..

uniform float uCubeSize;
uniform int uFace;
out vec4 outColor;

//----------------------------------------------------------------------------------------

mat3 rotMat;
float rand;
vec2 details;
float frequency;
float adder;

//---------------------------------------------------------------------------------------- 
// Do a 3D rock...
float height( in vec3 q)
{

    vec3 p = (q+adder)*frequency;

    float d = 0.0, a = .4;
    for (int i = 0; i < 10; i++)
    {
        float n = 1.0-abs(pnoise(p*.5))*1.5;
        d += (n + pnoise(p))*a;
        a *= 0.47;
        p = rotMat * p;
        p+=2.;
    }
    return d*1.2;
}

//----------------------------------------------------------------------------------------
float map(in vec3 p)
{
    float f = height(p);
    return length(p)-f;
}


//----------------------------------------------------------------------------------------
void mainCubemap( out vec4 C, in vec2 Coor, in vec3 rayOri, in vec3 rayDir )
{

    if(iFrame > 1) discard;

    frequency = .5;
    adder = 24.;


    rotMat = rotateMat3(-.56, .83) * 2.0;
   
    float f = height(rayDir);
    f = clamp(f, 0.0, 1.);
    
    
    
    C = vec4(f, vec3(0));
}

void main()
{
    vec2 uv = gl_FragCoord.xy * (2.0 / uCubeSize) - 1.0;
    // Invert the OpenGL cubemap sampling coordinates for each face.
    vec3 directions[6] = vec3[6](
        vec3( 1.0, -uv.y, -uv.x),
        vec3(-1.0, -uv.y,  uv.x),
        vec3( uv.x,  1.0,  uv.y),
        vec3( uv.x, -1.0, -uv.y),
        vec3( uv.x, -uv.y,  1.0),
        vec3(-uv.x, -uv.y, -1.0)
    );
    mainCubemap(outColor, gl_FragCoord.xy, vec3(0.0), normalize(directions[uFace]));
}

//----------------------------------------------------------------------------------------
