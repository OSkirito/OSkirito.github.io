// License Creative Commons Attribution-NonCommercial-ShareAlike 3.0 Unported License.
// By David Hoskins, 2022.
// From Remnant Lost: // https://www.shadertoy.com/view/Nl3SWs

out vec4 outColor;

// Create derivative noise texture

// @Shadertoy - PLease enable selectable buffer sizes.


// Normal random data with a sneaky curve...
// I've heard there's a bug on Windows, where the & doesn't work on some negative numbers.
// I've seen on on accessing -1 before, 

//--------------------------------------------------------------------------------------------------
float derivHash(ivec2 q2)
{
   uvec2 q = uvec2((q2+10) & TWRAP);  // ...Seeded and wrapped.
   float f = hash12(q);
   return pow(f, .7 )*1.4;
}

//--------------------------------------------------------------------------------------------------
void mainImage( out vec4 colour, in vec2 coord )
{

// Draw it ony once to relavent area...

// It seems the buffers are also doubled as I need to draw 2 frames...
  if (iFrame < 2 && coord.x < TSIZE && coord.y < TSIZE)
  {

    vec4 data, n;
    ivec2 co = ivec2(floor(coord));

    float a = derivHash(co);
    float b = derivHash((co+ivec2(1,0)));
    float c = derivHash((co+ivec2(0,1)));
    float d = derivHash((co+ivec2(1,1)));

// Pre-calc all the sums...
    data.x = a;	 		
    data.y = b-a; 			
    data.z = c-a; 			
    data.w = a - b - c + d;

    colour = data;
  }
  else discard;
}

void main()
{
    mainImage(outColor, gl_FragCoord.xy);
}
