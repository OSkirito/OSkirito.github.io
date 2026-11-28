// Mountainous by David Hoskins.
// https://www.shadertoy.com/view/WX3XRr
// Renders a huge landscape with raymarching.

// The port renders Buffer A at 512x512 independently of the window size.

uniform vec3 iResolution;
uniform float iTime;
uniform vec4 iMouse;
uniform sampler3D iChannel1;
uniform sampler2D iChannel2;
uniform samplerCube iChannel3;
out vec4 outColor;


// Bufer A:
// Prebuilt derivative calculations means only one sample per position is needed.
// It's 512x512 in size which returns greater variation in the landscape, at a slightly higher
// cost because of the texture cache.
// From 'Remnant Lost': // https://www.shadertoy.com/view/Nl3SWs


// Cube A: 
// Cubemapped rocks from here:
// From 'Own world' // https://www.shadertoy.com/view/Nl3SWs
// Unfortunately I can't use mipmapping for it because it breaks on some machines

// It's a bit of a nightmare finding a cool area; random camera positions,
// random landscape, random rocks, and clouds.
// One change can mean a LOT changes are needed sometimes.
// I'm sure there are better areas in here somewhere. But I had to stop somewhere :)


#define THRESHOLD .1
#define FAR 4000.0
#define ANG2 .73
#define ANG3  .83
const vec3 lightDir = normalize(vec3(3,3,2.5));

const mat2 rotMat = mat2(cos(ANG2), sin(ANG3), -sin(ANG3), cos(ANG2))*2.;


vec3 cameraPos, cameraTar;
float gTime;
float gCloudScale = 3000.0;
mat3 squiffMatrix;
bool hitCell = false;
vec3 cellLocation  = vec3(0);

//--------------------------------------------------------------------------------------------------
// For the rock location...
// 2x2 cells..
vec3 voronoi( in vec2 p )
{

    const float scale = 0.0041;
    vec2 offset = vec2(2.334,2.5);
 
    p = p * scale-.5;
    p+=offset;

    
    vec2 f = fract(p);
    p = floor(p);
    

    float minDistSq = 1e10;
    vec2 bestCell = vec2( 0.0 );

    for (int j = 0; j <= 1; j++)
    for (int i = 0; i <= 1; i++)
    {
        vec2 g = vec2(i, j);
        vec2 o = (hash22( p + g )*.5 - 0.5 );
        vec2 r = g - f + o;
        float d = dot(r, r);
        if ( d < minDistSq )
        {
            minDistSq = d;
            bestCell = p  + g + 0.5 + o;
        }
    }
    

    return vec3( sqrt( minDistSq), bestCell-offset)/scale;
}

//--------------------------------------------------------------------------

float noise( in vec2 x )
{
    vec2 p = floor(x);
    vec2 f = fract(x);
    f = f*f*(3.0-2.0*f);
    
    float res = mix(mix( hash12(p), hash12(p+ vec2(1.0, 0.0)),f.x),
                    mix( hash12(p+ vec2(.0, 1.0)), hash12(p+ vec2(1.0, 1.0)),f.x),f.y);
    return res;
}

//--------------------------------------------------------------------------
float terrain( in vec2 p, const int iter)
{
    p *= 0.0015;
    
    vec2 d = vec2(0.0);


    float a = .0;
    float b = 1.0;


    for (int i = 0; i < iter; i++)
    {
        p+= vec2(1.3, 3.4);
        vec3 n = noiseD(iChannel2,p);

        d += n.yz;
        a += b*n.x/(1.+dot(d,d));
		b *= 0.5;
        p = rotMat*p;
    } 

    return a*120.0;
}

//-----------------------------------------------------------------------
// The rocks live in the cubemap...
float rock(vec3 p, vec2 rot, int it)
{
    //p = rotMat * p;
    p *= rotateMat3(rot.x, rot.y);
    p = normalize(p);
    return textureLod(iChannel3, p, 0.0).x;
    
}

//-----------------------------------------------------------------------
// Make sure the camera movement doesn't look jerky, by follow reoplacine the rocks SDF with a bump...
float mapHeight(vec3 p, int it)
{
    float land = terrain(p.xz, it);
    vec3 cell = voronoi(p.xz);
    vec2 ballCenterXZ = cell.yz;
    float dist = cell.x;

    float ballRadius = hash12(ballCenterXZ) * 80.0 + 35.0; //..Ball and bit more
    float rockBump = ballRadius * (1.0 - smoothstep(0.0, ballRadius, dist));

    return land + rockBump;
}

//-----------------------------------------------------------------------
float map(vec3 p, int it)
{
    
    float land = terrain(p.xz, it);
    float d = p.y - land;
    
    vec3 cell = voronoi(p.xz);
    vec2 ballCenterXZ = cell.yz;
    
    
    float ballRadius = hash12(ballCenterXZ) * 80.0 + 20.0;
    
    // Optimization box: Only calculate sphere SDF if the ray is physically close
    if (cell.x < ballRadius) 
    {
    
        float centerLand = terrain(ballCenterXZ, it);
        
        // Make it underground a bit...
        vec3 ballCentre = vec3(ballCenterXZ.x, centerLand-ballRadius*.2, ballCenterXZ.y);
        
        vec2 rot = hash22(ballCenterXZ) * TAU;// Rotate the rock
        
        // Subtract the rock position from the ball...
        float dRock = length(p - ballCentre) - (rock(p - ballCentre, rot, it)*ballRadius);
        d = smin(d, dRock, 4.);

    }
    

    return d;
}

//-----------------------------------------------------------------------
vec3 cameraPath( float t )
{
    vec3 p = vec3(1500.0 * sin(2.63*t) + 1000.0*cos(t*.8)+530.,
                  100.,
                  1500.0 * cos(1.715*t) + 1000.0*cos(t*1.2)-600. );
    //p += 600.;
	return vec3(p);
} 


//-----------------------------------------------------------------------
mat3 getCameraBasis(float t)
{
	cameraPos = cameraPath(t + 0.0);
    float h = mapHeight(cameraPos, 5);
    cameraPos.y = h+20.;
	cameraTar = cameraPath(t + .2);
    cameraTar.y = cameraPos.y+sin(-t*20.+9.)*50.;
    
    vec3 far	 	= cameraPath(t + .3);
    vec2 v1 = (far.xz-cameraPos.xz);
    vec2 v2 = (cameraTar.xz-cameraPos.xz);
    float roll = clamp(getAngle(v1 , v2)*2., -.9, .9  );


	vec3 cp = vec3(sin(roll), cos(roll),0.0);
    vec3 cw = normalize(cameraTar-cameraPos);
	vec3 cu = normalize(cross(cw,cp));
	vec3 cv = normalize(cross(cu,cw));
    return mat3(cu, cv, cw);
}


//-----------------------------------------------------------------------
float binarySubdivision(in vec3 rO, in vec3 rD, vec2 t)
{
    float halfwayT;
  
    for (int i = ZERO; i < 5; i++)
    {

        halfwayT = dot(t, vec2(.5));
        float d = map(rO + halfwayT*rD, 5); 
        t = mix(vec2(t.x, halfwayT), vec2(halfwayT, t.y), step(THRESHOLD, d));
    }

	return halfwayT;
}

//-----------------------------------------------------------------------
vec3 fog( in vec3 col, float t )
{
    vec3 ext = exp2(-t*0.0004*vec3(1,1.5,4)); 
    return col*ext + (1.0-ext)*vec3(0.55,0.55,0.58); // 0.55
}


//-----------------------------------------------------------------------
float  rayMarch(vec3 dir, vec2 uv)
{
    
    float d = hash12(uv*4000.)* 10.;
    float oldD = .0;

    int i;
    vec3 id;
    for (i = ZERO; i < 250; i++)
    {
        vec3 p = cameraPos+dir*d;
        float e = map(p, 6);
        if ((e) < THRESHOLD || d > FAR) break;
        
        oldD = d; 
        d += e*.63 ;
    }
    if (d > FAR)
        return .0;
    else
    {
        //d = binarySubdivision(cameraPos, dir, vec2(oldD, d));
    }
    return d;
}

//-----------------------------------------------------------------------
// Get multiple layers of the volume, lot's of testing needed here...
float getCloudVolume(vec3 p, float top)
{
    p.y= p.y*5.;//..Some flattness and movement...
    p+= vec3(gTime*.2 + 3.4,
             +.5,
             gTime*.15+4.4);
    mat3 rot = rotateMat3(1.7,.8)*2.;
    
    
    float f = textureLod(iChannel1, p, 0.).x;p *= rot;
    f += textureLod(iChannel1, p,0.).x*.6; p *= rot;
    f += textureLod(iChannel1, p,0.).x*.3; p *= rot;
    //f += textureLod(iChannel1, p, 0.).x*.2; p *= rot;
    f = smoothstep(top-.3,top,p.y)*f;
    
    
    return smoothstep(0.0, 1.,f-.1 );
}


//-----------------------------------------------------------------------
vec3 cloudMarch(vec3 col, vec3 dir, vec2 uv, float end)
{

    vec3 cam = cameraPos / gCloudScale;
    
    end /= gCloudScale;
    float top = 800.0 / gCloudScale;

    float d = hash12(uv * 400.0)*2. / gCloudScale;
    vec4 cc = vec4(0.8, 0.5, 0.5, 0.5);
    vec4 sum = vec4(0.0);

    for (int i = ZERO; i < 500; i++)
    {
        vec3 p = cam + dir * d;
        float f = getCloudVolume(p, top);

        // Crude cloud colouring, based on density.
        cc = vec4(vec3(.6 - f * 0.6 ), f * 0.2);
        cc.rgb = fog(cc.rgb, d * gCloudScale);

        d += 4.0 / gCloudScale;

        cc.rgb *= cc.a;
        sum += cc * (1.0 - sum.a);

        if (sum.a > 0.99 || p.y > top ||d > end)
        {
            break;
        }
    }

    col = col * (1.0 - sum.a) + sum.rgb;
    return col;
}


float cloudShadowMarch(vec3 pos, vec3 dir, vec2 uv, float end)
{
    
    pos = pos / gCloudScale;
    end /= gCloudScale;
    float top = 800.0 / gCloudScale;

    
    float d = hash12(uv * 400.0)*3. / gCloudScale;
    float sum = .0;

    for (int i = ZERO; i < 200; i++)
    {
        vec3 p = pos + dir * d;
        float f = getCloudVolume(p, top);
        sum += f*.1;

        d += 8.0 / gCloudScale;
        

        if (sum > 0.99 || p.y > top || d > end)
        {
            break;
        }
    }

    return 1.0-sum;
}
//-----------------------------------------------------------------------
vec3 getNormal(vec3 pos, float distance)
{
int itr = 13 - clamp(int(log2(distance*.04)), 0, 13);
    distance *= .0003;
	vec2 eps = vec2(distance, 0.0);
    
	vec3 nor = vec3(
	    map(pos+eps.xyy, itr) - map(pos-eps.xyy, itr),
	    map(pos+eps.yxy, itr) - map(pos-eps.yxy, itr),
	    map(pos+eps.yyx, itr) - map(pos-eps.yyx, itr));
	return normalize(nor);
}


//-----------------------------------------------------------------------
vec3 landDiffuse(vec3 pos, vec3 nor)
{
    vec3 p= pos;
    vec3 mat = vec3(.3, .2, .2 );
    float  n = noise(p.xz*.06);
    float  n2 = noise(p.xz*.02);
    mat = mix(mat, vec3(.6, .5, .4), n);
    mat = mix(mat, vec3(1., .8, .7), smoothstep(0.5,.6,abs(nor.y))*(1.0 - smoothstep(.6, .65, abs(nor.y))));
    // Grass...
    mat = mix(mat, vec3(n*.5+.1,.3,.0), smoothstep(0.8, 1.,nor.y));
    // Random rock texture...
    mat = mix(mat, vec3(.2,0.1,.0), 1.0 - smoothstep(0., .8, n2));
    // Do some normal side details...
    float g = abs(cos(pos.y*.05));
    mat = mix(mat, vec3(g *.5,g*.3,g*.2), (1.0 - smoothstep(.8, .9, nor.x)) * smoothstep(0.7, .8, nor.x));
    
    mat = mix(mat, vec3(.1,0.1,0), (1.0 - smoothstep(.2, .24, abs(nor.z))) * smoothstep(0.1, .2, abs(nor.z)));
    
    // Snow...
    float snow = smoothstep(150., 300.0, p.y);
    mat = mix(mat, vec3(2.,2.,2.), snow*smoothstep(0.3,1.,nor.y)); 

    return mat;
}
/*
//-----------------------------------------------------------------------
vec3 testNoiseTexture(vec2 uv)
{

    uv*=9.;
    uv+=iTime*1.;
   float b = 1., a = 0.0;
   vec2 d = vec2(0);
   
    for (int i = 0; i < 4; i++)
    {
        uv+= vec2(52., 23.5);
       vec3 n = noiseD(iChannel2, uv);
       //vec3 n = noised(uv);

        d += n.zy;
        a += b*n.x/(1.+sqrt(dot(d,d)));
		b *= 0.5;
        uv = rotMat*uv;
        //uv += n.yy;
    } 
    return vec3(a*.7);
}
*/

//-----------------------------------------------------------------------
float shadow( in vec3 ro, in vec3 rd, in float mint )
{
    float res = 1.0;
    float t = mint;

    for( int i=ZERO; i<20; i++ )
    {
        vec3  pos = ro + t*rd;
       float  e = map( pos, 6);
        
        res = min( res, 18.0*e/t );
        if( res<0.01 || pos.y > 300. ) break;
        t += clamp( e, 4.0 + t*0.05, 200.0 );
    }
     return clamp( res, 0.1, 1.0 );
 }

//-----------------------------------------------------------------------
vec3 getSky(vec3 dir)
{
    vec3 col = vec3(.1, .2, 0.4);
    col = mix(col, vec3(.2, .3,.4),smoothstep(0.0, .3,abs(dir.y)));
    return col;
}

//-----------------------------------------------------------------------
float fbmCloud( in vec2 p )
{
    vec2 d = vec2(0);
    float a = 0.;
    float b = 1.0;
    for (int i = 0; i < 7; i++)
    {
        p+= vec2(1.3, 3.4);
        vec3 n = noiseD(iChannel2,p);
        d += n.yz;
        a += b*n.x/(2.+dot(d,d))-.15;
		b *= 0.53;
        p = rotMat*p;

    }
    return a;
}

//-----------------------------------------------------------------------
vec4 cirrusClouds(in vec3 col, in vec3 ro, in vec3 rd )
{
    float d = (3000.0-ro.y)/max(rd.y, 0.00001);
    
    vec3 pos = ro + rd*d;
    
    float c = fbmCloud(pos.xz*.0005);
    c = smoothstep(-.5, 1.0,c);

    col = mix(col, vec3(1), c);
    
    return vec4(fog(col, d*.1), c);
}

 
//-----------------------------------------------------------------------
//-----------------------------------------------------------------------
vec4 shadeSample(vec2 uv, mat3 cameraBasis)
{
    if (abs(uv.y) > .42)
        return vec4(0);

    vec3 dir = normalize(uv.x * cameraBasis[0] + uv.y * cameraBasis[1] + cameraBasis[2]);
    
    //squiffMatrix = rotateX(12.37) * rotateY(-13.3) * rotateZ(17.73);
    
    vec3 col = vec3(0.3);
    float dist = rayMarch(dir, uv);
    vec3 sky = getSky(dir);
    if (dist != 0.0)
    {
        vec3 p = cameraPos+dir*dist;
        vec3 nor = getNormal(p, dist);
        
     
        float l = max(dot(nor, lightDir), 0.0);
        col = landDiffuse(p, nor);
     
        float sh = shadow(p, lightDir,4.);
        sh = min(sh, cloudShadowMarch(p, lightDir, uv, 2000.));

        col*=l*sh;
        col += smoothstep(0., 1.,nor.y)*getSky(nor)*.2;
        col = fog(col, dist);
        
        
        
     }else
     {
         col = cirrusClouds(sky, cameraPos, dir).xyz;
         dist = FAR;
         // Some sun glare
         col += pow(max(dot(dir, lightDir),0.0), 15.0);

     }
    // Two rayMarches for the same scene!...
    // Only draw clouds up to the ground distanec.
     
     col =  cloudMarch(col, dir, uv, dist);
     // Some weird contrasting...
     col= col*col*1.7+col*1.3;

    
     return vec4(tanh(col), 1);

}

void mainImage(out vec4 color, vec2 fragCoord)
{
    const vec2 sampleOffsets[4] = vec2[4](
        vec2(-1.0, -1.0), vec2(1.0, -1.0),
        vec2(-1.0,  1.0), vec2(1.0,  1.0)
    );
    vec2 uv = (fragCoord - iResolution.xy * .5) / iResolution.y;
    float sampleOffset = .25 / iResolution.y;

    if (abs(uv.y) - sampleOffset > .42)
    {
        color = vec4(0);
        return;
    }

    gTime = (iTime + 127.) * .015 + (iMouse.x / iResolution.x) * 2.;
    mat3 cameraBasis = getCameraBasis(gTime);

    // Keep the sample positions fixed so AA cannot introduce frame-to-frame jitter.
    vec4 sum = vec4(0);
    for (int i = 0; i < 4; ++i)
        sum += shadeSample(uv + sampleOffsets[i] * sampleOffset, cameraBasis);
    color = sum * .25;
}

void main()
{
    mainImage(outColor, gl_FragCoord.xy);
}
