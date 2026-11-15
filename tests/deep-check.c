#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <string.h>
#include "../core/mandelbrot.c"
#include "../core/deep-zoom.c"
static void require(int valid,const char *message){if(!valid){fprintf(stderr,"%s\n",message);exit(1);}}
static void input_decimal(uint32_t *target,const char *text){
    /* Independent base-10 long division of the fractional part. All fixtures
       have |coordinate|<4. This does not use the core's double conversion. */
    unsigned integer=(unsigned)strtoul(text,NULL,10);
    char decimal[1024];unsigned length=0;while(*text && *text!='.')++text;if(*text)++text;
    while(*text){decimal[length++]=*text++-'0';}
    clear_big(target);target[fraction]=integer;
    for(unsigned bit=0;bit<fraction*32;++bit){
        unsigned carry=0;for(unsigned j=length;j--;){unsigned d=decimal[j]*2+carry;decimal[j]=d%10;carry=d/10;}
        if(carry)target[fraction-1-bit/32]|=1u<<(31-bit%32);
    }
}
static void prepare(const char *real,int rs,const char *imag,int is,int exponent,unsigned iterations){
    require(deep_allocate((unsigned)(-2*exponent+192),iterations),"Allocation failed");
    input_decimal(cr_big,real);input_decimal(ci_big,imag);
    if(real[0]=='2')cr_big[fraction]=2;
    deep_begin(rs,is,1,exponent,33,17);
    while(!deep_reference(128)){}deep_finish();
    deep_configure(33,17,1,exponent,iterations,rs,is);
}
static void check_bla_pruning(void){
    const char *real[]={"0","1","0.25","0"},*imag[]={"0","0","0","1"};
    const int radii[]={-1600,-512,-30};unsigned saved=deep_options;
    for(unsigned fixture=0;fixture<4;++fixture){
        require(deep_allocate(288,65),"BLA pruning fixture allocation failed");
        input_decimal(cr_big,real[fixture]);input_decimal(ci_big,imag[fixture]);
        deep_begin(1,1,1,-512,33,17);while(!deep_reference(128)){}
        require(!precision_needed,"BLA pruning reference needs precision");
        for(unsigned phase=0;phase<2;++phase)for(unsigned radius=0;radius<3;++radius){
            deep_set_options((saved&~DEEP_BLA_ONE)|(phase?DEEP_BLA_ONE:0));
            image_radius=ext(1,0,radii[radius]);
            unsigned count=0;for(unsigned level=0;level<deep_header->levels;++level)count+=deep_header->length[level];
            memset(approximations,0xa5,count*sizeof(*approximations));deep_finish();
            for(unsigned level=0;level<deep_header->levels;++level)for(unsigned j=0;j<deep_header->length[level];++j){
                Approximation b=approximations[deep_header->offset[level]+j];
                /* c=0 has zero derivative; c=1 escapes before a full block.
                 * c=1/4 and c=i stay bounded and have nonzero derivatives
                 * after n=0. The two tiny footprints retain every such block;
                 * 2^-30 exceeds all single-step radii and rejects every merge. */
                int valid=fixture>=2 && radius<2 && (phase || j);
                if(!valid){Approximation zero={0};require(!memcmp(&b,&zero,sizeof(b)),"Invalid BLA block was not pruned");continue;}
                unsigned steps=16u<<level,start=phase+j*steps;
                require(b.steps==steps && b.radius.r>0,"Pruning removed a valid BLA block");
                /* Independently differentiate the orbit step by step. This
                 * checks retained jumps without reproducing merge_bla. */
                double ar=1,ai=0,br=0,bi=0;
                for(unsigned n=start;n<start+steps;++n){
                    double zr=2*normal_double(orbit[n]),zi=2*orbit[n].i*power_two(orbit[n].e);
                    double next_ar=zr*ar-zi*ai,next_br=zr*br-zi*bi+1;
                    ai=zr*ai+zi*ar;ar=next_ar;bi=zr*bi+zi*br;br=next_br;
                }
                double actual[]={normal_double(b.a),b.a.i*power_two(b.a.e),normal_double(b.b),b.b.i*power_two(b.b.e)};
                double expected[]={ar,ai,br,bi};
                for(unsigned k=0;k<4;++k)require(fabs(actual[k]-expected[k])<=1e-12*(1+fabs(expected[k])),
                    "Pruning changed a retained BLA derivative");
            }
        }
    }
    deep_set_options(saved);
}
static void check_local_reference_reuse(void){
    unsigned saved=deep_options;uint32_t expected[32*8];
    for(unsigned certificate=0;certificate<2;++certificate){
        unsigned iterations=certificate?16:128;
        deep_set_options(saved|DEEP_REUSE_REFERENCE|DEEP_LAZY_REFERENCE|DEEP_BLACK_CERTIFICATE);
        require(deep_allocate(288,iterations),"Reference reuse allocation failed");
        input_decimal(cr_big,"0.75");input_decimal(ci_big,"0.1");
        require(deep_configure(129,65,1,-40,iterations,-1,1),"Reference reuse configuration failed");
        require(deep_render_tile(0,0,32,8)==sizeof(expected) && deep_local_references==1,"Initial reference reuse miss failed");
        require(reference_bounded==(int)certificate,"Reference reuse certificate fixture changed");
        require(local_reference_contains(0,8,32,8) && !local_reference_contains(0,16,32,8),
            "Reference reuse containment accepted an outside corner");
        require(deep_render_tile(0,8,32,8)==sizeof(expected) && !deep_local_references,"Contained tile did not reuse its reference");
        if(certificate)require(deep_certified_pixels==256 && !deep_certificate_iterations,"Cached certificate was recomputed");
        memcpy(expected,output,sizeof(expected));
        require(deep_grow_precision(fraction*32+64),"Reference reuse precision growth failed");
        require(deep_render_tile(0,8,32,8)==sizeof(expected) && !deep_local_references && !memcmp(expected,output,sizeof(expected)),
            "Precision growth invalidated or damaged a finished local reference");
        require(deep_render_tile(32,8,32,8)==sizeof(expected) && deep_local_references==1,"Outside tile reused the wrong reference");
        deep_set_options(deep_options^DEEP_SERIES_NORMS);
        require(deep_render_tile(32,8,32,8)==sizeof(expected) && deep_local_references==1,"Option change retained a stale reference");
        input_decimal(cr_big,"0.9");input_decimal(ci_big,"0.3");
        require(deep_configure(129,65,1,-40,iterations,-1,1),"Reference reuse frame change failed");
        require(deep_render_tile(32,8,32,8)==sizeof(expected) && deep_local_references==1,"New frame reused the old centre");
    }
    /* A low-precision API caller can have a limb quantum larger than a pixel.
     * Growing the arena preserves that already-rounded reference centre, so
     * only a freshly built reference can acquire the containment guarantee. */
    deep_set_options(saved|DEEP_REUSE_REFERENCE|DEEP_LAZY_REFERENCE);
    require(deep_allocate(64,16),"Low-precision reference reuse allocation failed");
    input_decimal(cr_big,"0.5");input_decimal(ci_big,"0.5");
    require(deep_configure(64,16,1,-80,16,1,1),"Low-precision reference reuse configuration failed");
    require(deep_render_tile(16,4,32,8)==sizeof(expected),"Low-precision reference fixture failed");
    require(!local_reference_contains(16,5,32,8),"Low-precision reference acquired an unjustified containment proof");
    require(deep_grow_precision(128),"Low-precision reference growth failed");
    require(!local_reference_contains(16,5,32,8),"Growth retroactively certified a rounded reference centre");
    require(deep_render_tile(16,5,32,8)==sizeof(expected) && deep_local_references==1,
        "Growth reused a reference built below the containment precision");
    require(deep_render_tile(16,6,32,8)==sizeof(expected) && !deep_local_references,
        "Fresh high-precision reference did not become reusable");
    deep_set_options(saved);
}
/* Independent row-wise schoolbook product (the former production algorithm).
 * Short products leave limbs below fraction unspecified, so the checks below
 * compare the kept limbs, the truncation and the rounding flag against this. */
static void reference_product(uint32_t *out,const uint32_t *a,const uint32_t *b,unsigned n){
    for(unsigned j=0;j<2*n;++j)out[j]=0;
    for(unsigned j=0;j<n;++j){
        uint64_t carry=0;
        for(unsigned k=0;k<n;++k){uint64_t value=(uint64_t)a[j]*b[k]+out[j+k]+carry;out[j+k]=(uint32_t)value;carry=value>>32;}
        out[j+n]=(uint32_t)carry;
    }
}
static int reference_rounded(const uint32_t *full){for(unsigned j=0;j<fraction;++j)if(full[j])return 1;return 0;}
static void require_kept(const uint32_t *full,const uint32_t *truncated,int rounded,int whole,const char *message){
    require(!memcmp(full+fraction,product+fraction,digits*sizeof(uint32_t)),message);
    require(!whole || !memcmp(full,product,2*digits*sizeof(uint32_t)),message);
    require(!memcmp(full+fraction,truncated,digits*sizeof(uint32_t)),message);
    require(rounded==reference_rounded(full),message);
}
static void check_short_products(void){
    uint32_t random=0x2545f491u;
    for(unsigned n=3;n<=40;++n){
        require(deep_allocate((n-1)*32,32),"Short product allocation failed");
        uint32_t *full=malloc(2*digits*sizeof(uint32_t));require(full!=NULL,"Short product fixture allocation failed");
        for(unsigned sample=0;sample<200;++sample){
            for(unsigned j=0;j<digits;++j){
                random=random*1664525u+1013904223u;
                cr_big[j]=sample%5==0?UINT32_MAX:sample%5==1?(j+1<digits?UINT32_MAX:random>>8):random;
                random=random*1664525u+1013904223u;
                ci_big[j]=sample%5==0?UINT32_MAX:sample%5==2?(j?0:random):random;
            }
            reference_product(full,cr_big,ci_big,digits);
            rounded_product=0;multiply_big(scratch[6],cr_big,ci_big);
            require_kept(full,scratch[6],rounded_product,0,"Short product differs from the full product");
            reference_product(full,cr_big,cr_big,digits);
            rounded_product=0;square_big(scratch[6],cr_big);
            require_kept(full,scratch[6],rounded_product,0,"Short square differs from the full square");
        }
        free(full);
    }
}
static void check_squares(void){
    const unsigned precisions[]={64,96,256,1024,3424};uint32_t random=0x691683b7u;
    for(unsigned p=0;p<sizeof(precisions)/sizeof(precisions[0]);++p){
        require(deep_allocate(precisions[p],32),"Square allocation failed");
        uint32_t *expected=malloc(2*digits*sizeof(uint32_t));require(expected!=NULL,"Square fixture allocation failed");
        for(unsigned sample=0;sample<400;++sample){
            for(unsigned j=0;j<digits;++j){random=random*1664525u+1013904223u;
                cr_big[j]=sample==0?UINT32_MAX:sample==1?(j%2?0:UINT32_MAX):sample==2?0:random;}
            reference_product(expected,cr_big,cr_big,digits);
            rounded_product=0;multiply_big(scratch[6],cr_big,cr_big);
            require_kept(expected,scratch[6],rounded_product,0,"Product of equal operands lost a carry");
            rounded_product=0;square_big(scratch[7],cr_big);
            require_kept(expected,scratch[7],rounded_product,0,"Specialized square lost a carry");
            require(!memcmp(scratch[6],scratch[7],digits*sizeof(uint32_t)),"Specialized square changed truncation");
        }
        free(expected);
    }
}
static void check_karatsuba(void){
    const unsigned sizes[]={31,32,33,34,54,64,108,128};unsigned saved=deep_options;
    uint32_t random=0x91f273a5u;
    for(unsigned test=0;test<sizeof(sizes)/sizeof(sizes[0]);++test){
        require(deep_allocate((sizes[test]-1)*32,32),"Karatsuba allocation failed");
        uint32_t *expected=malloc(2*digits*sizeof(uint32_t));require(expected!=NULL,"Karatsuba fixture allocation failed");
        for(unsigned sample=0;sample<80;++sample){
            for(unsigned j=0;j<digits;++j){
                random=random*1664525u+1013904223u;cr_big[j]=sample==0?UINT32_MAX:sample==1?0:random;
                random=random*1664525u+1013904223u;ci_big[j]=sample==0?UINT32_MAX:sample==2?0:random;
            }
            reference_product(expected,cr_big,ci_big,digits);
            deep_set_options(saved&~DEEP_KARATSUBA);rounded_product=0;multiply_big(scratch[6],cr_big,ci_big);
            require_kept(expected,scratch[6],rounded_product,0,"Schoolbook product mismatch");
            deep_set_options(saved|DEEP_KARATSUBA);rounded_product=0;multiply_big(scratch[7],cr_big,ci_big);
            require_kept(expected,scratch[7],rounded_product,digits>=KARATSUBA_MULTIPLY_MIN,"Karatsuba product mismatch");
            require(!memcmp(scratch[6],scratch[7],digits*sizeof(uint32_t)),"Karatsuba truncation mismatch");
        }
        free(expected);
    }
    deep_set_options(saved);
}
static unsigned karatsuba_workspace(unsigned n,unsigned minimum){
    if(n<minimum)return 0;
    unsigned h=n-n/2;return 2*h+karatsuba_workspace(h,minimum);
}
/* Odd sizes and squares use the generalized split. Results must equal the
 * schoolbook integers exactly, and the recursion must stay inside its 2n-limb
 * workspace: scratch[6] and scratch[7] carry fixed_pixel's live coordinate. */
static void check_karatsuba_general(void){
    for(unsigned n=1;n<=KARATSUBA_MAX_LIMBS;++n)
        require(karatsuba_workspace(n,KARATSUBA_MULTIPLY_MIN)<=2*n && karatsuba_workspace(n,KARATSUBA_SQUARE_MIN)<=2*n,
            "Karatsuba workspace exceeds two limb blocks");
    const unsigned sizes[]={23,24,25,31,32,33,34,35,47,48,49,63,64,65,66,97,107,108,109,128,129,200,255};unsigned saved=deep_options;
    uint32_t random=0x5bd1e995u;
    for(unsigned test=0;test<sizeof(sizes)/sizeof(sizes[0]);++test){
        require(deep_allocate((sizes[test]-1)*32,32),"Generalized Karatsuba allocation failed");
        require(digits==sizes[test],"Unexpected Karatsuba limb count");
        uint32_t *expected=malloc(2*digits*sizeof(uint32_t)),*truncated=malloc(digits*sizeof(uint32_t));
        require(expected && truncated,"Generalized Karatsuba fixture allocation failed");
        for(unsigned sample=0;sample<120;++sample){
            for(unsigned j=0;j<digits;++j){
                random=random*1664525u+1013904223u;
                cr_big[j]=sample==0?UINT32_MAX:sample==1?0:sample==2?(j<digits/2?0:UINT32_MAX):
                    sample==3?(j<digits/2?UINT32_MAX:0):sample==4?(j==digits-1?1:0):random;
                random=random*1664525u+1013904223u;
                ci_big[j]=sample==0?UINT32_MAX:sample==2?(j<digits/2?UINT32_MAX:0):sample==3?0:random;
            }
            for(unsigned square=0;square<2;++square){
                reference_product(expected,cr_big,square?cr_big:ci_big,digits);
                deep_set_options(saved&~DEEP_KARATSUBA);rounded_product=0;
                if(square)square_big(truncated,cr_big);else multiply_big(truncated,cr_big,ci_big);
                require_kept(expected,truncated,rounded_product,0,square?"Schoolbook square mismatch":"Schoolbook product mismatch");
                for(unsigned j=0;j<2*digits;++j)scratch[6][j]=0xa5a5a5a5u^j;
                deep_set_options(saved|DEEP_KARATSUBA);rounded_product=0;
                if(square)square_big(scratch[0],cr_big);else multiply_big(scratch[0],cr_big,ci_big);
                for(unsigned j=0;j<2*digits;++j)require(scratch[6][j]==(0xa5a5a5a5u^j),"Karatsuba workspace overflow");
                require_kept(expected,scratch[0],rounded_product,digits>=(square?KARATSUBA_SQUARE_MIN:KARATSUBA_MULTIPLY_MIN),
                    square?"Karatsuba square mismatch":"Odd Karatsuba product mismatch");
                require(!memcmp(truncated,scratch[0],digits*sizeof(uint32_t)),"Generalized Karatsuba truncation mismatch");
            }
        }
        free(expected);free(truncated);
    }
    deep_set_options(saved);
}
static void check_growth_and_resume(void){
    for(unsigned local=0;local<2;++local){
    prepare("0.0",1,"1.0",1,local?-40:-400,2048);
    image_radius=(Extended){0};
    require(deep_configure(33,17,1,local?-40:-400,2048,1,1),"Imported reference configuration failed");
    require(deep_render_tile(0,0,7,3)==7*3*4,"Growth fixture render failed");
    if(!local)require(deep_skipped>0,"Imported reference lost its BLA footprint");
    unsigned data=deep_data_size(),old_digits=digits;uint32_t saved[21];memcpy(saved,output,sizeof(saved));
    unsigned char *reference=malloc(data);uint32_t *centre=malloc(4*digits*sizeof(uint32_t));
    require(reference && centre,"Growth fixture allocation failed");memcpy(reference,arena,data);
    memcpy(centre,cr_big,digits*4);memcpy(centre+digits,ci_big,digits*4);
    memcpy(centre+2*digits,frame_real,digits*4);memcpy(centre+3*digits,frame_imag,digits*4);
    require(deep_grow_precision(fraction*32+64),"Precision growth failed");
    require(digits==old_digits+2 && !memcmp(reference,arena,data),"Precision growth damaged reference payload");
    uint32_t *centres[]={cr_big,ci_big,frame_real,frame_imag};
    for(unsigned k=0;k<4;++k)require(!centres[k][0] && !centres[k][1] &&
        !memcmp(centre+k*old_digits,centres[k]+2,old_digits*4),"Precision growth moved the centre");
    require(!memcmp(saved,output,sizeof(saved)),"Precision growth damaged tile output");
    /* Simulate an interrupted boundary after a valid prefix, then make sure
       resume neither rewrites that prefix nor loses the remaining coordinates. */
    tile_completed=8;for(unsigned j=8;j<21;++j)output[j]=0;
    require(deep_render_tile_resume(0,0,7,3)==7*3*4 && tile_completed==21,"Tile resume failed");
    require(!memcmp(saved,output,sizeof(saved)),"Tile resume changed pixel values");
    require(!deep_render_tile_resume(0,0,6,3),"Resume accepted a different tile");
    free(reference);free(centre);
    }
    prepare("0.0",1,"0.0",1,-40,2048);
    require(deep_render_tile(0,0,33,17)==33*17*4 && !deep_local_references && !deep_reference_iterations,
        "Analytical interior unnecessarily prepared a local reference");
    deep_skipped=(UINT64_C(1)<<33)+17;
    require(deep_stat_skipped()==8589934609.0,"Skipped iteration statistics overflowed");
    deep_reset_stats();
}
static void check_rescaled_addition(void){
    unsigned saved_options=deep_options;deep_set_options(saved_options|DEEP_RESCALED);
    uint32_t random=0xe61a57c3u;
    for(unsigned sample=0;sample<20000;++sample){
        double values[6];
        for(unsigned j=0;j<6;++j){random=random*1664525u+1013904223u;values[j]=(int32_t)random*0x1p-31;}
        if(!(sample%17))values[0]=0;
        if(!(sample%23))values[3]=0x1p-500;
        int exponent=sample%3==0?-1600:sample%3==1?-40:1000;
        Extended a=ext(values[0],values[1],exponent),b=ext(values[2],values[3],exponent-(int)(sample%33));
        Extended c=ext(values[4],values[5],exponent-4-(int)(sample%29));
        Extended expected=add_ext(add_ext(a,b),c),actual=add_three_ext(a,b,c);
        require(!memcmp(&expected,&actual,sizeof(expected)),"Rescaled addition changed exact floating-point result");
    }
    deep_set_options(saved_options);
}
static void check_exact_exponent_shifts(void){
    /* Complex values are only doubled by the hot loop. In particular, even
       a subnormal secondary mantissa must survive multiplication by two and
       the old normalization's exact division by two. Negative shifts are
       used only on real scalar norms/bounds: applying them to an arbitrary
       subnormal complex component would not reproduce the old underflow. */
    const Extended complex_values[]={
        {0.5,0x1p-1074,-1600,0},{-0x1.fffffffffffffp-1,-0x1p-1074,1600,0},
        {0x1p-1074,-0.5,-1000000,0},{-0x1p-1022,0x1.fffffffffffffp-1,1000000,0},
        {0.75,-0.75,0,0},{0,0,0,0}
    };
    for(unsigned j=0;j<sizeof(complex_values)/sizeof(complex_values[0]);++j){
        Extended a=complex_values[j],expected=scale_ext(a,2),actual=shift_ext(a,1);
        require(!memcmp(&expected,&actual,sizeof(actual)),"Exponent doubling changed a complex mantissa");
    }
    const int exponents[]={-1000000,-1600,-1074,-1022,0,1024,1600,1000000};
    const double mantissas[]={0.5,0x1.0000000000001p-1,0.75,0x1.fffffffffffffp-1};
    const int shifts[]={-48,-30,1};
    for(unsigned e=0;e<sizeof(exponents)/sizeof(exponents[0]);++e)
        for(unsigned m=0;m<sizeof(mantissas)/sizeof(mantissas[0]);++m)
            for(unsigned s=0;s<sizeof(shifts)/sizeof(shifts[0]);++s){
                Extended a={mantissas[m],0,exponents[e],0};
                Extended expected=scale_ext(a,power_two(shifts[s])),actual=shift_ext(a,shifts[s]);
                require(!memcmp(&expected,&actual,sizeof(actual)),"Exponent shift changed a scalar bound");
            }
    for(unsigned s=0;s<sizeof(shifts)/sizeof(shifts[0]);++s){
        Extended zero={0},actual=shift_ext(zero,shifts[s]);
        require(!memcmp(&zero,&actual,sizeof(zero)),"Exponent shift changed canonical zero");
    }
}
static void check_reference_coordinates(void){
    require(deep_allocate(1024,32),"Reference coordinate fixture allocation failed");
    spacing_extended=ext(1.1764705882352942,0,-400);
    const double offsets[]={0,0.5,-0.5,31.5,-16383.5,1000000000.0};
    for(unsigned j=0;j<sizeof(offsets)/sizeof(offsets[0]);++j){
        big_from_extended(xr_big,spacing_extended);big_from_extended(xi_big,ext(absd(offsets[j]),0,0));
        multiply_big(ci_big,xr_big,xi_big);pixel_offset_big(cr_big,offsets[j]);
        require(!memcmp(cr_big,ci_big,digits*sizeof(uint32_t)),"Local reference centre lost coordinate bits");
    }
}
static void check_big_conversion(void){
    require(deep_allocate(2048,32),"Conversion fixture allocation failed");
    for(unsigned j=0;j<fraction;++j)cr_big[j]=UINT32_MAX;
    cr_big[fraction]=1;
    require(normal_double(big_extended(cr_big,-1))==-2.0,
        "A coordinate just above -2 lost significant bits in conversion");
    clear_big(cr_big);cr_big[fraction]=1;cr_big[fraction-1]=1;cr_big[fraction-2]=4096;
    require(normal_double(big_extended(cr_big,1))==0x1.0000000100001p0,
        "Fixed-point conversion omitted a mantissa bit in the third limb");
    /* Move the same 53-bit value far below the normal-double exponent range. */
    clear_big(cr_big);cr_big[2]=1;cr_big[1]=1;cr_big[0]=4096;
    Extended converted=big_extended(cr_big,1);
    require(converted.r==0x1.0000000100001p-1 && converted.e==65-32*(int)fraction,
        "Extended conversion changed the leading mantissa or exponent");
}
static void check_adaptive_boundaries(void){
    unsigned saved=deep_options;
    const unsigned variants[]={11,27,267,511};
    const unsigned regions[][4]={{112,56,33,17},{113,57,33,17},{111,55,33,17}};
    uint32_t expected[561];
    for(unsigned fixture=0;fixture<2;++fixture){
        unsigned w=fixture?33:257,h=fixture?17:129,zoom=fixture?1600:400;
        double base=fmax(3.0/w,2.5/h);int exponent=(int)floor(log2(base)-zoom);
        double spacing=ldexp(base,-(int)zoom-exponent);
        for(unsigned region=0;region<(fixture?1u:3u);++region){
            unsigned tx=fixture?0:regions[region][0],ty=fixture?0:regions[region][1];
            for(unsigned variant=0;variant<sizeof(variants)/sizeof(variants[0]);++variant){
                deep_set_options(variants[variant]);
                require(deep_allocate((unsigned)(-2*exponent+192),4096),"Adaptive boundary allocation failed");
                input_decimal(cr_big,fixture?"0":"2");input_decimal(ci_big,fixture?"1":"0");
                deep_begin(fixture?1:-1,1,spacing,exponent,w,h);
                while(!deep_reference(128)){}deep_finish();
                require(deep_configure(w,h,spacing,exponent,4096,fixture?1:-1,1),"Adaptive boundary configuration failed");
                require(deep_render_tile(tx,ty,33,17)==sizeof(expected),"Adaptive boundary render failed");
                if(!variant)memcpy(expected,output,sizeof(expected));
                else require(!memcmp(expected,output,sizeof(expected)),"Local reference changed a boundary pixel");
                for(unsigned y=0;y<17;++y)for(unsigned x=0;x<33;++x){
                    unsigned px=tx+x,py=ty+y;
                    if(!fixture && py==h/2){
                        /* Independent exact set membership: [-2,1/4] is in
                           the set; every real c<-2 escapes on the first step. */
                        require((output[y*33+x]==UINT32_C(0xff000000))==(px>=w/2),
                            "Local reference moved an exact real-axis pixel");
                    }
                    if(fixture && px==w/2 && py==h/2){
                        /* c=i has orbit i, -1+i, -i, -1+i, ... exactly. */
                        require(output[y*33+x]==UINT32_C(0xff000000),
                            "Local reference moved the exact c=i centre");
                    }
                }
            }
        }
    }
    deep_set_options(saved);
}
static void check_analytic_deep_boundaries(void){
    for(unsigned fixture=0;fixture<2;++fixture){
        require(deep_allocate(512,32),"Analytical deep boundary allocation failed");
        clear_big(cr_big);clear_big(ci_big);
        cr_big[fraction-1]=UINT32_C(0x40000000);
        if(fixture)cr_big[fraction]=1;
        /* The displacement exists in limbs even though the double centre
           rounds onto +1/4 or -5/4. Neither point may bypass the orbit. */
        unsigned bit=fraction*32-400;
        cr_big[bit/32]|=UINT32_C(1)<<(bit%32);
        /* -5/4-tiny is real and therefore in the set (decided exactly on the
           axis); a tiny imaginary part keeps it a pure bulb-boundary test. */
        if(fixture)ci_big[bit/32]|=UINT32_C(1)<<(bit%32);
        int sign=fixture?-1:1;
        deep_begin(sign,1,1,-400,1,1);
        while(!deep_reference(32)){}deep_finish();
        require(!deep_needs_precision(),"Analytical deep boundary reference failed");
        require(deep_configure(1,1,1,-400,32,sign,1),"Analytical deep boundary configuration failed");
        require(centre_real==(fixture?-1.25:0.25),"Analytical deep boundary did not exercise rounding");
        require(!known_interior(centre_real,centre_imag),"Rounded deep boundary accepted as interior");
        require(deep_render_tile(0,0,1,1)==4 && deep_stat_perturb_iterations()>0,
                "Deep limb boundary bypassed the orbit path");
    }
}
static void prepare_cusp_certificate(unsigned iterations){
    require(deep_allocate(288,iterations),"Black certificate allocation failed");
    input_decimal(cr_big,"0.25001303030608202512367228146490787920114208693622703805203855154104530811309814453125");
    input_decimal(ci_big,"0.0000000749182661172659014323139709291501879399356733646442307872348465025424957275390625");
    require(deep_configure(3840,2160,1.7996498782013155,-43,iterations,1,-1),
        "Black certificate configuration failed");
}
static void check_black_certificates(void){
    unsigned saved=deep_options;
    const unsigned cases[][4]={{960,540,8,4},{1920,1080,32,8},{0,0,8,4}};
    uint32_t expected[256];
    for(unsigned fixture=0;fixture<3;++fixture){
        unsigned tx=cases[fixture][0],ty=cases[fixture][1],w=cases[fixture][2],h=cases[fixture][3];
        for(unsigned enabled=0;enabled<2;++enabled){
            deep_set_options((saved&~DEEP_BLACK_CERTIFICATE)|(enabled?DEEP_BLACK_CERTIFICATE:0));
            prepare_cusp_certificate(9216);
            require(deep_render_tile(tx,ty,w,h)==w*h*4,"Black certificate render failed");
            if(!enabled){
                memcpy(expected,output,w*h*4);
                require(!deep_certificate_iterations && !deep_certified_pixels,"Disabled certificate did work");
            }else{
                require(!memcmp(expected,output,w*h*4),"Black certificate changed a pixel");
                if(fixture<2){
                    require(deep_certified_pixels==w*h && !deep_perturb_iterations && !deep_dd_iterations,
                        "Black certificate did not replace the pixel orbits");
                    require(fixture?(deep_certificate_iterations>9216 && deep_certificate_iterations<2*9216):
                        deep_certificate_iterations==9216,
                        "Black certificate did not exercise its expected scalar/series path");
                    /* Independently run fixed-point pixel orbits at four
                       corners and the centre after the uniform proof. */
                    const unsigned sample_x[]={0,w-1,0,w-1,w/2},sample_y[]={0,0,h-1,h-1,h/2};
                    for(unsigned j=0;j<5;++j){
                        Extended dc=ext(((double)sample_x[j]+0.5-0.5*w)*spacing_extended.r,
                            (0.5*h-(double)sample_y[j]-0.5)*spacing_extended.r,spacing_extended.e);
                        require(fixed_pixel(dc)==UINT32_C(0xff000000) && !precision_needed,
                            "Certified black pixel escaped in a fixed-point orbit");
                    }
                }else require(!deep_certified_pixels && expected[0]!=UINT32_C(0xff000000),
                    "Escaping reference incorrectly certified black");
            }
        }
    }
    /* A larger footprint cannot be certified, so it must retain exactly the
       original colour-accurate prefix instead of using the coarse remainder. */
    Extended original[8];unsigned prefix;
    deep_set_options(saved&~DEEP_BLACK_CERTIFICATE);prepare_cusp_certificate(9216);
    require(prepare_local_reference(1920,1080,64,32),"Certificate fallback reference failed");
    prefix=series_start;memcpy(original,series_coefficients,sizeof(original));
    deep_set_options(saved|DEEP_BLACK_CERTIFICATE);prepare_cusp_certificate(9216);
    require(prepare_local_reference(1920,1080,64,32) && !reference_bounded,
        "Wide uncertain footprint was certified");
    require(prefix==series_start && !memcmp(original,series_coefficients,sizeof(original)),
        "Failed certificate changed the normal series prefix");
    /* The same exact centre really escapes later. A finite-budget proof may
       never become a permanent membership shortcut. */
    prepare_cusp_certificate(40000);
    require(prepare_local_reference(1904,1076,32,8),"Long certificate reference failed");
    require(deep_header->count==34366 && !reference_bounded && !deep_certificate_iterations,
        "Finite-budget certificate incorrectly claimed permanent membership");
    deep_set_options(saved);
}
static void prepare_cusp_precise_series(void){
    require(deep_allocate(288,10496),"Precise prefix allocation failed");
    input_decimal(cr_big,"0.2500130302909066233189455074779471041381893800707269907845908818444513599388301372528076171875");
    input_decimal(ci_big,"0.000000075132663698447208529708670575067558725977190196843036318341546575538814067840576171875");
    require(deep_configure(3840,2160,1.0530572952760489,-48,10496,1,-1),"Precise prefix configuration failed");
}
static void check_precise_series(void){
    unsigned saved=deep_options;
    const unsigned variants[]={0,DEEP_TIGHT_SERIES,DEEP_PRECISE_SERIES,DEEP_PRECISE_SERIES|DEEP_TIGHT_SERIES};
    const unsigned cases[][4]={{0,0,32,16},{1920,1080,32,16},{1916,1078,8,4}};
    uint32_t expected[512];
    for(unsigned fixture=0;fixture<3;++fixture){
        unsigned before_prefix=0,dd_prefix=0,before_count=0;uint64_t before_iterations=0,before_reference=0;
        unsigned tx=cases[fixture][0],ty=cases[fixture][1],w=cases[fixture][2],h=cases[fixture][3];
        for(unsigned variant=0;variant<sizeof(variants)/sizeof(variants[0]);++variant){
            deep_set_options(779|variants[variant]);prepare_cusp_precise_series();
            require(deep_render_tile(tx,ty,w,h)==w*h*4 && !precision_needed,"Precise prefix render failed");
            if(!variant){
                memcpy(expected,output,w*h*4);before_prefix=series_start;before_iterations=deep_perturb_iterations;
                before_count=deep_header->count;before_reference=deep_reference_iterations;
                require(!prefix_dd_used && !prefix_dd_active,"Disabled precise prefix constructed DD coefficients");
            }else{
                require(!memcmp(expected,output,w*h*4),"More accurate prefix changed a pixel");
                require(series_start>before_prefix && deep_perturb_iterations<before_iterations,
                    "Accurate prefix did not replace ordinary iterations");
                require((prefix_dd_used!=0)==((variants[variant]&DEEP_PRECISE_SERIES)!=0 && w*h>=PRECISE_SERIES_MIN_PIXELS),
                    "Accurate prefix chose the wrong arithmetic");
                /* The replay stops after its DD prefix: it adds some, but at most
                   one more pass of, reference work and leaves the orbit intact. */
                require(deep_header->count==before_count && (prefix_dd_used?
                    deep_reference_iterations>before_reference && deep_reference_iterations<=2*before_reference:
                    deep_reference_iterations==before_reference),
                    "Precise prefix replay changed the reference or hid its work");
                if(variant==2)dd_prefix=series_start;
                if(variant==3)require(series_start==dd_prefix,"Tight option overrode an already built DD prefix");
            }
            if(variant==2){
                /* Independent fixed arithmetic checks coloured and difficult
                   pixels; it shares neither the polynomial nor DD arithmetic. */
                const unsigned sx[]={0,w-1,w/2},sy[]={0,h-1,h/2};
                for(unsigned j=0;j<3;++j){
                    Extended dc=ext(((double)sx[j]+0.5-0.5*w)*spacing_extended.r,
                        (0.5*h-(double)sy[j]-0.5)*spacing_extended.r,spacing_extended.e);
                    uint32_t actual=output[sy[j]*w+sx[j]],independent=fixed_pixel(dc);
                    require(!precision_needed && (actual==UINT32_C(0xff000000))==(independent==UINT32_C(0xff000000)),
                        "Precise prefix disagreed with fixed-point membership");
                    for(unsigned channel=0;channel<4;++channel)
                        require(abs((int)((actual>>(8*channel))&255)-(int)((independent>>(8*channel))&255))<=1,
                            "Precise prefix disagreed with fixed-point colour");
                }
            }
        }
    }
    /* A successful finite-budget proof must bypass the precise replay even
       when requested. This is a non-analytic high-period cusp32 tile. */
    deep_set_options(779|DEEP_PRECISE_SERIES);prepare_cusp_certificate(9216);
    require(deep_render_tile(1920,1080,32,8)==32*8*4 && deep_certified_pixels==256,
        "Precise replay certificate fixture failed");
    require(!prefix_dd_used && !prefix_dd_active && !series_start && deep_reference_iterations==9216,
        "Certified tile unnecessarily replayed its reference");
    /* A completed prefix survives reference reuse and limb-precision growth. */
    deep_set_options(779|DEEP_PRECISE_SERIES|DEEP_REUSE_REFERENCE);prepare_cusp_precise_series();
    require(deep_render_tile(0,0,32,16)==sizeof(expected),"Precise prefix reuse fixture failed");
    memcpy(expected,output,sizeof(expected));unsigned prefix=series_start;
    Extended coefficients[8];memcpy(coefficients,series_coefficients,sizeof(coefficients));
    require(deep_grow_precision(352),"Precise prefix precision growth failed");
    require(!prefix_dd_active && series_start==prefix && !memcmp(coefficients,series_coefficients,sizeof(coefficients)),
        "Precision growth damaged a completed prefix");
    require(deep_render_tile(0,0,32,16)==sizeof(expected) && !deep_reference_iterations && series_start==prefix &&
        !memcmp(expected,output,sizeof(expected)),"Cached precise prefix changed after growth");
    /* A short reference selects tight coefficients without a second pass. */
    deep_set_options((779&~DEEP_BLACK_CERTIFICATE)|DEEP_PRECISE_SERIES);
    prepare("0.1",-1,"0.1",1,-48,128);
    deep_reset_stats();
    require(prepare_local_reference(0,0,33,17) && !prefix_dd_used && !prefix_dd_active && series_start==128 &&
        deep_reference_iterations==128,"Short reference unnecessarily replayed its orbit");
    /* Explicitly start in-flight construction, then exercise public reference
       and import resets independently of the setup-amortization policy. */
    deep_begin(-1,1,1,-48,33,17);prefix_dd_begin();deep_reference(32);
    require(prefix_dd_used && prefix_dd_active && series_start==32,"Precise prefix lifecycle fixture failed");
    deep_begin(-1,1,1,-48,33,17);
    require(!prefix_dd_active && !prefix_dd_used,"Public reference begin retained stale DD coefficients");
    while(!deep_reference(128)){}
    require(!prefix_dd_active && !prefix_dd_used,"Public reference unexpectedly constructed a local prefix");
    deep_begin(-1,1,1,-48,33,17);prefix_dd_begin();deep_reference(32);
    require(prefix_dd_active,"Precise prefix import fixture failed");
    require(deep_configure(33,17,1,-48,128,-1,1) && !prefix_dd_active && !prefix_dd_used,
        "Frame configuration retained an in-flight precise prefix");
    /* Outside its proved exponent domain both new options retain the old
       algorithm and its exact bytes. */
    for(unsigned variant=0;variant<2;++variant){
        deep_set_options(779|(variant?DEEP_PRECISE_SERIES|DEEP_TIGHT_SERIES:0));
        prepare("0.743643887037151",-1,"0.13182590420533",1,-24,4096);
        require(deep_render_tile(13,7,7,3)==84 && !prefix_dd_used,"Precise prefix escaped its exponent guard");
        if(!variant)memcpy(expected,output,84);
        else require(!memcmp(expected,output,84),"Guarded precise prefix changed the legacy path");
    }
    deep_set_options(saved);
}
static void check_variants(void){
    unsigned saved_options=deep_options;
    const unsigned variants[]={11,15,27,43,75,139,255,267,511,779};uint32_t expected[561];
    for(unsigned fixture=0;fixture<3;++fixture){
        for(unsigned variant=0;variant<sizeof(variants)/sizeof(variants[0]);++variant){
            /* The exponent-1600 case needs only the baseline and adaptive
               combination here; independent BigInt WASM fixtures cover its colours. */
            if(fixture==2 && variant!=0 && variant!=2 && variant!=7 && variant!=8)continue;
            deep_set_options(variants[variant]);
            if(!fixture)prepare("0.743643887037151",-1,"0.13182590420533",1,-32,4096);
            else prepare("0.0",1,"1.0",1,fixture==1?-400:-1600,2048);
            unsigned width=fixture?33:7,height=fixture?17:3,tx=fixture?0:13,ty=fixture?0:7;
            unsigned bytes=deep_render_tile(tx,ty,width,height),retries=0;
            while(!bytes && deep_needs_precision() && retries++<32){
                require(deep_grow_precision(fraction*32+64),"Variant precision growth failed");
                bytes=deep_render_tile_resume(tx,ty,width,height);
            }
            require(bytes==width*height*4,"Variant render did not settle");
            if(!variant)memcpy(expected,output,bytes);
            else for(unsigned pixel=0;pixel<width*height;++pixel){
                require((expected[pixel]==UINT32_C(0xff000000))==(output[pixel]==UINT32_C(0xff000000)),
                    "Variant changed membership");
                for(unsigned channel=0;channel<4;++channel){
                    int a=(expected[pixel]>>(channel*8))&255,b=(output[pixel]>>(channel*8))&255;
                    require(abs(a-b)<=1,"Variant colour differs beyond the existing one-channel bound");
                }
            }
        }
    }
    deep_set_options(saved_options);
}
/* The double perturbation path must agree with the Extended path on local
 * references: identical membership, at most one level per channel, and the
 * same comparison with the direct fixed-point orbit for sample pixels. */
static void check_double_perturbation(void){
    unsigned saved=deep_options;
    static uint32_t extended_tile[256*64];
    for(unsigned fixture=0;fixture<3;++fixture){
        unsigned tx=fixture==2?1792:1920-128,ty=fixture==2?1040:1080-32,w=256,h=64;
        for(unsigned variant=0;variant<2;++variant){
            deep_set_options(variant?deep_default_options():deep_default_options()&~DEEP_DOUBLE_PERTURB);
            if(fixture==0)prepare_cusp_certificate(9216);
            else if(fixture==1)prepare_cusp_precise_series();
            else {
                require(deep_allocate(288,7680),"Double path allocation failed");
                input_decimal(cr_big,"0.743643887037151");input_decimal(ci_big,"0.13182590420533");
                require(deep_configure(3840,2160,1,-37,7680,-1,1),"Double path configuration failed");
            }
            unsigned bytes=deep_render_tile(tx,ty,w,h),retries=0;
            while(!bytes && deep_needs_precision() && retries++<32){
                require(deep_grow_precision(fraction*32+64),"Double path precision growth failed");
                bytes=deep_render_tile_resume(tx,ty,w,h);
            }
            require(bytes==w*h*4,"Double path render did not settle");
            if(!variant){memcpy(extended_tile,output,bytes);continue;}
            require(deep_perturb_iterations>0,"Double path fixture did not perturb");
            for(unsigned pixel=0;pixel<w*h;++pixel){
                require((extended_tile[pixel]==UINT32_C(0xff000000))==(output[pixel]==UINT32_C(0xff000000)),
                    "Double perturbation changed membership");
                for(unsigned channel=0;channel<3;++channel){
                    int a=(extended_tile[pixel]>>(channel*8))&255,b=(output[pixel]>>(channel*8))&255;
                    require(abs(a-b)<=1,"Double perturbation colour differs");
                }
            }
            /* Direct orbits for a sparse subset, against the same frame grid. */
            for(unsigned pixel=0;pixel<w*h;pixel+=331){
                unsigned x=pixel%w,y=pixel/w;
                Extended dc=ext(((double)(tx+x)+0.5-reference_origin_x)*spacing_extended.r,
                    (reference_origin_y-(double)(ty+y)-0.5)*spacing_extended.r,spacing_extended.e);
                uint32_t direct=fixed_pixel(dc);
                if(deep_needs_precision())continue;
                require((direct==UINT32_C(0xff000000))==(output[pixel]==UINT32_C(0xff000000)),
                    "Double perturbation membership differs from the fixed orbit");
                for(unsigned channel=0;channel<3;++channel){
                    int a=(direct>>(channel*8))&255,b=(output[pixel]>>(channel*8))&255;
                    require(abs(a-b)<=1,"Double perturbation differs from the fixed orbit");
                }
            }
        }
    }
    deep_set_options(saved);
}
/* DD perturbation must agree with the direct fixed-point orbit wherever it
 * decides a pixel, at a local depth, a global depth and beyond the double range. */
static void check_dd_perturbation(void){
    const struct {const char *r,*i;int rs,is,e;unsigned limit;} fixtures[]={
        {"0.743643887037151",".13182590420533",-1,1,-37,4096},
        {"0.0","1.0",1,1,-400,2048},
        {"0.0","1.0",1,1,-1600,4096}};
    unsigned decided=0;
    for(unsigned f=0;f<3;++f){
        prepare(fixtures[f].r,fixtures[f].rs,fixtures[f].i,fixtures[f].is,fixtures[f].e,fixtures[f].limit);
        require(dd_perturbation_ready(),"DD reference copy missing");
        for(unsigned y=0;y<17;++y)for(unsigned x=0;x<33;++x){
            Extended dc=ext((double)x-16,8-(double)y,fixtures[f].e);
            uint32_t a=0;int state=dd_perturb_pixel(dc,&a);
            if(state!=1)continue;
            uint32_t b=fixed_pixel(dc);
            if(deep_needs_precision())continue;
            require((a==UINT32_C(0xff000000))==(b==UINT32_C(0xff000000)),"DD perturbation membership mismatch");
            for(unsigned ch=0;ch<3;++ch)require(abs((int)((a>>(ch*8))&255)-(int)((b>>(ch*8))&255))<=1,"DD perturbation colour mismatch");
            ++decided;
        }
    }
    require(decided>900,"DD perturbation decided too few pixels");
}
/* Exactly real views near c=-2: a real reference stops by its derivative rule
 * instead of demanding about one bit per iteration, and pixel rows that are
 * exactly real are decided without any reference. Results agree with the
 * direct fixed-point orbit. */
static void check_real_axis(void){
    unsigned saved=deep_options;deep_set_options(deep_default_options());
    prepare("1.8",-1,"0.0",1,-100,26112);
    require(!deep_needs_precision() && deep_header->count<26112 && deep_header->count>64,
        "Real reference did not stop by its derivative rule");
    for(int j=-6;j<=6;++j)for(int k=1;k<=3;++k){
        Extended dc=ext(j*37.0+0.5,k*0.5,-100);
        uint32_t a=perturb_pixel(dc),b=fixed_pixel(dc);
        if(deep_needs_precision())continue;
        require((a==UINT32_C(0xff000000))==(b==UINT32_C(0xff000000)),"Truncated real reference changed membership");
        for(unsigned ch=0;ch<3;++ch)require(abs((int)((a>>(ch*8))&255)-(int)((b>>(ch*8))&255))<=1,"Truncated real reference changed colour");
    }
    /* Local zoom, odd height: the middle row is exactly real and black. */
    require(deep_allocate(224,13056),"Axis allocation failed");
    input_decimal(cr_big,"1.99999994484928247856047162588000304676481875363273968230370556883879196163888991577550768852233886718");
    clear_big(ci_big);
    require(deep_configure(1920,1081,1.3,-59,13056,-1,1),"Axis configuration failed");
    require(deep_render_tile(0,540,256,1)==256*4 && !deep_local_references && !deep_reference_iterations,
        "Exact axis row built a reference");
    for(unsigned x=0;x<256;++x)require(output[x]==UINT32_C(0xff000000),"Exact axis pixel was not black");
    require(deep_render_tile(0,539,256,1)==256*4 && deep_local_references==1,"Row beside the axis skipped its reference");
    deep_set_options(saved);
}
/* T1: the colour certificate returns exactly colour()'s palette entry, rejects
 * phases within its reserve of an integer, and every accepted index is the
 * index of the exact smooth phase for all magnitudes within the spread. The
 * tolerance and event band satisfy the relation stated at escape_spread. */
static double exact_phase(unsigned n,double m){return 96*(n+1-log2(0.5*log2(m)));}
static void check_colour_certificate(void){
    require(orbit_tolerance<=0x1p-14 && event_band>=escape_spread(orbit_tolerance*2.001,2.001,4.001) && event_band<=0.15,
        "Orbit tolerance and event band are inconsistent");
    unsigned saved_limit=limit,accepted=0,rejected=0;limit=1u<<30;
    for(unsigned n=1;n<=100001;n+=25000)for(unsigned j=0;j<100000;++j){
        double m=3.999+j*1e-7,phase=colour_phase(n,m),fractional=phase-floor(phase),reserve=colour_reserve(n);
        uint32_t pixel=0;
        /* Without orbit spread the formula reserve alone cannot reject. */
        require(certified_colour(n,m,0,&pixel) && pixel==colour(n,m),"Formula-limited colour was not accepted");
        int certain=certified_colour(n,m,0x1p-17/colour_slope*2,&pixel);
        double wide=colour_slope*(0x1p-17/colour_slope*2)*(1+0x1p-40)+reserve;
        require(certain==(fractional>wide && fractional<1-wide),"Colour certificate reserve test changed");
        if(fractional<=reserve || fractional>=1-reserve){++rejected;continue;}
        ++accepted;
        require(pixel==colour(n,m) && floor(exact_phase(n,m))==floor(phase),"Certified colour differs from the exact index");
        double distance=fractional<0.5?fractional-reserve:1-reserve-fractional,spread=distance/colour_slope*0.999;
        if(spread<0x1p-7){
            require(certified_colour(n,m,spread,&pixel),"Colour certificate rejected an admissible spread");
            require(floor(exact_phase(n,m-spread))==floor(phase) && floor(exact_phase(n,m+spread))==floor(phase),
                "Colour certificate accepted a spread across an index boundary");
        }
        if(distance*1.001>0x1p-17)require(!certified_colour(n,m,distance/colour_slope*1.001,&pixel),"Colour certificate ignored its spread");
    }
    uint32_t pixel=0;
    require(!certified_colour(7,4.5,0x1p-7,&pixel),"Colour certificate accepted a large spread");
    require(certified_colour(limit,4.5,1,&pixel) && pixel==UINT32_C(0xff000000),"Limit escape is no longer black");
    require(accepted>450000 && rejected>0,"Colour certificate fixture lost its coverage");
    limit=saved_limit;
}
/* S1: pausing after the local reference and resuming yields the same tile and
 * builds the reference once; certified black tiles and precision growth too. */
static void check_reference_pause(void){
    unsigned saved=deep_options;deep_set_options(deep_default_options());
    static uint32_t expected[32*8];
    const unsigned cases[][4]={{1920-16,1080-4,32,8},{960,540,8,4}};
    for(unsigned c=0;c<2;++c)for(unsigned paused=0;paused<2;++paused){
        unsigned tx=cases[c][0],ty=cases[c][1],w=cases[c][2],h=cases[c][3];
        if(c)prepare_cusp_certificate(9216);else prepare_cusp_precise_series();
        deep_set_reference_pause(paused);
        unsigned bytes=deep_render_tile(tx,ty,w,h),pauses=0,attempts=0;double references=deep_local_references;
        while(!bytes && attempts++<64){
            if(deep_reference_paused())++pauses;
            else{require(deep_needs_precision(),"Paused tile failed");require(deep_grow_precision(fraction*32+64),"Pause growth failed");}
            bytes=deep_render_tile_resume(tx,ty,w,h);references+=deep_local_references;
        }
        require(bytes==w*h*4 && references==1,"Paused tile did not settle with one reference");
        if(!paused){memcpy(expected,output,bytes);require(!pauses,"Reference pause without request");}
        else require(pauses==1 && !memcmp(expected,output,bytes),"Reference pause changed the tile");
    }
    deep_set_reference_pause(0);deep_set_options(saved);
}
/* Sampled iteration limits: escape iterations agree with an independent
 * 60-digit decimal orbit (0.25000011: 9470), the bounded escape at c=2 is
 * iteration 2, exact cycles and the limit itself return 0; two points off
 * the real axis match the same decimal orbit (15 and 315). */
static void check_probe(void){
    const struct {const char *real;int rs;const char *imag;unsigned limit,expected;} cases[]={
        {"0.25000011",1,"0",20000,9470},{"0.25000011",1,"0",9469,0},{"2",1,"0",64,2},
        {"1",-1,"0",4096,0},{"0",1,"0",4096,0},{"0.3",1,"0.6",4096,15},{"0.75",-1,"0.01",4096,315}};
    for(unsigned j=0;j<sizeof(cases)/sizeof(*cases);++j){
        unsigned result=UINT32_MAX;
        for(unsigned bits=224;result==UINT32_MAX && bits<=224+64*8;bits+=64){
            require(deep_allocate(bits,16),"Probe allocation failed");
            input_decimal(cr_big,cases[j].real);input_decimal(ci_big,cases[j].imag);
            result=deep_probe(cases[j].rs,1,cases[j].limit);
        }
        require(result!=UINT32_MAX,"Probe needed unbounded precision");
        require(result==cases[j].expected,"Probe escape iteration differs");
    }
}
int main(void){
    check_probe();
    check_colour_certificate();check_reference_pause();
    check_real_axis();
    check_dd_perturbation();
    check_double_perturbation();
    require(!deep_allocate(0,512),"Invalid precision accepted");
    require(!deep_allocate(0x7fffffbfu,0x7fffffbfu),"Workspace size overflow was accepted");
    check_bla_pruning();check_local_reference_reuse();check_short_products();check_squares();check_karatsuba();check_karatsuba_general();check_growth_and_resume();check_rescaled_addition();check_exact_exponent_shifts();check_reference_coordinates();
    check_big_conversion();check_adaptive_boundaries();check_analytic_deep_boundaries();check_black_certificates();check_precise_series();check_variants();
    prepare("0.743643887037151",-1,"0.13182590420533",1,-32,4096);
    unsigned comparisons=0;
    for(unsigned y=0;y<17;++y)for(unsigned x=0;x<33;++x){
        Extended dc=ext((double)x+0.5-16.5,8.5-(double)y-0.5,-32);
        uint32_t accelerated=perturb_pixel(dc),expected=fixed_pixel(dc);
        for(unsigned channel=0;channel<3;++channel){
            int difference=(int)((accelerated>>(8*channel))&255)-(int)((expected>>(8*channel))&255);
            require(abs(difference)<=1,"Perturbation differs from precise orbit");
        }
        ++comparisons;
    }
    prepare("0.0",1,"1.0",1,-400,2048);
    unsigned skipped_before=deep_skipped;
    for(unsigned y=0;y<17;++y)for(unsigned x=0;x<33;++x){
        Extended dc=ext((double)x-16,8-(double)y,-400);
        uint32_t a=perturb_pixel(dc),b=fixed_pixel(dc);
        for(unsigned ch=0;ch<3;++ch)require(abs((int)((a>>(ch*8))&255)-(int)((b>>(ch*8))&255))<=1,"Scaled deep orbit mismatch");
        ++comparisons;
    }
    require(deep_skipped>skipped_before,"Extreme deep zoom did not use BLA");
    prepare("0.0",1,"1.0",1,-1600,4096);
    for(int j=-3;j<=3;++j){Extended dc=ext(j,j,-1600);require(perturb_pixel(dc)==fixed_pixel(dc),"Extended exponent mismatch");}
    /* Exercise normalized multiplication and exact fixed-point limb carries. */
    for(unsigned j=1;j<1000;++j){
        Extended a=ext(j*0.123,-(double)j*0.031,-400),b=ext(j*0.017,j*0.023,390),p=mul_ext(a,b);
        double r=(j*0.123*j*0.017+j*0.031*j*0.023)*0x1p-10;
        require(fabs(normal_double(p)-r)<1e-11*fabs(r),"Scaled multiplication mismatch");
    }
    printf("Deep fixed-point, perturbation/BLA, fallback and extended exponents passed (%u pixel comparisons; depths 2^32, 2^400, 2^1600).\n",comparisons+7);
    return 0;
}
