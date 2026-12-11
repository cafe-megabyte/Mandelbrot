/* "Centre minibrot": finds the nucleus of the lowest-period (largest) minibrot
 * near the view centre and estimates its size and orientation.
 *
 * Built only into its own module, nucleus.wasm (web/native/nucleus-adapter.c),
 * which includes deep-zoom.c for its fixed-point arithmetic. The render
 * engines never include this file, so their code stays byte-identical.
 *
 * The centre is written at nucleus_input_address() like a view centre (see
 * writeCentre in web/view.js); its signs go to nucleus_begin. Steps:
 *   nucleus_period  ball method: first n with |z_n| < r |dz_n/dc|.
 *   nucleus_newton  one Newton step c -= z_p(c) / z_p'(c), in place.
 *   nucleus_size    size estimate 1/(beta lambda^2): scale and rotation of
 *                   the minibrot relative to the whole set.
 *   nucleus_shape   lambda''/lambda'^2 of the multiplier lambda(c) at the
 *                   nucleus: about 1 for a cardioid (a minibrot), about 0
 *                   for a disk (a bulb). Exactly 1 and 0 for periods 1 and 2.
 * Complex results (the step, the size) are read with nucleus_real/imag/
 * exponent: (real + i imag) * 2^exponent. Included after deep-zoom.c. */

static double nucleus_result_real, nucleus_result_imag;
static int nucleus_result_exponent;
static Extended nucleus_step_error;

static void nucleus_store(Extended value) {
    nucleus_result_real = value.r; nucleus_result_imag = value.i; nucleus_result_exponent = value.e;
}
static Extended nucleus_reciprocal(Extended a) {
    /* Canonical values have max(|r|,|i|) in [1/2,1): the norm cannot overflow. */
    double norm = a.r*a.r+a.i*a.i;
    return norm ? ext(a.r/norm, -a.i/norm, -a.e) : (Extended){0};
}
static void nucleus_reset(void) {
    prefix_dd_active = prefix_dd_used = 0; orbit_double_ready = 0;
    xr_sign = xi_sign = 1; clear_big(xr_big); clear_big(xi_big);
}
/* Certified error of the fixed-point orbit, as in deep_probe. */
static Extended nucleus_error(Extended error, Extended previous) {
    error = mul_ext(add_ext(scale_ext(previous,2),error),error);
    if (rounded_product) error = add_ext(error, ext(4,0,-32*(int)fraction));
    return error;
}

unsigned nucleus_abi(void) { return 1; }
/* The deep-zoom workspace: a centre and limb scratch, no reference orbit. */
unsigned nucleus_allocate(unsigned bits) { return deep_allocate(bits, 16); }
unsigned nucleus_grow_precision(unsigned bits) { return deep_grow_precision(bits); }
unsigned nucleus_input_address(void) { return deep_input_address(); }
unsigned nucleus_digits(void) { return deep_digits(); }
void nucleus_begin(int real_sign, int imag_sign) { cr_sign = real_sign; ci_sign = imag_sign; }
int nucleus_real_sign(void) { return cr_sign; }
int nucleus_imag_sign(void) { return ci_sign; }
double nucleus_real(void) { return nucleus_result_real; }
double nucleus_imag(void) { return nucleus_result_imag; }
int nucleus_exponent(void) { return nucleus_result_exponent; }
/* Upper bound on the error of the last Newton step: mantissa * 2^exponent. */
double nucleus_error_mantissa(void) { return nucleus_step_error.r; }
int nucleus_error_exponent(void) { return nucleus_step_error.e; }

/* Returns the first period after `after`, 0 when the centre escapes or none is
 * found up to limit, or UINT32_MAX when the precision does not suffice (retry
 * with more bits). */
unsigned nucleus_period(double radius, int radius_exponent, unsigned after, unsigned limit) {
    nucleus_reset();
    Extended r = ext(radius,0,radius_exponent), dz = {0}, error = {0}, previous = {0};
    for (unsigned n = 1; n <= limit; ++n) {
        dz = add_ext(mul_ext(scale_ext(current_big(),2),dz), ext(1,0,0));
        rounded_product = 0;
        orbit_step(cr_big,cr_sign,ci_big,ci_sign);
        Extended z = current_big();
        error = nucleus_error(error, previous);
        if (escape_magnitude(z) > 4) return 0;
        Extended magnitude = norm_ext(z), bound = mul_ext(r,norm_ext(dz));
        if (error.r && !less_ext(error, mul_ext(add_ext(magnitude,bound), ext(1,0,-32)))) return UINT32_MAX;
        if (n > after && less_ext(magnitude,bound)) return n;
        previous = magnitude;
    }
    return 0;
}

/* One Newton step on the centre. Stores the step taken (complex) and its error
 * bound. Returns 0 when the orbit escapes or the derivative vanishes. */
unsigned nucleus_newton(unsigned period) {
    nucleus_reset();
    Extended dz = {0}, error = {0}, previous = {0};
    for (unsigned n = 0; n < period; ++n) {
        dz = add_ext(mul_ext(scale_ext(current_big(),2),dz), ext(1,0,0));
        rounded_product = 0;
        orbit_step(cr_big,cr_sign,ci_big,ci_sign);
        Extended z = current_big();
        error = nucleus_error(error, previous);
        /* Far from a nucleus the orbit may leave the fixed-point range. */
        if (escape_magnitude(z) > 16) return 0;
        previous = norm_ext(z);
    }
    if (!dz.r && !dz.i) return 0;
    Extended inverse = nucleus_reciprocal(dz), step = mul_ext(current_big(), inverse);
    nucleus_store(step);
    nucleus_step_error = mul_ext(error, norm_ext(inverse));
    /* c -= step, one component at a time; scratch[4] is free after the orbit. */
    if (step.r) {
        big_from_extended(scratch[4], ext(step.r,0,step.e));
        cr_sign = sum_big(cr_big, cr_big, cr_sign, scratch[4], step.r < 0 ? 1 : -1);
    }
    if (step.i) {
        big_from_extended(scratch[4], ext(step.i,0,step.e));
        ci_sign = sum_big(ci_big, ci_big, ci_sign, scratch[4], step.i < 0 ? 1 : -1);
    }
    return 1;
}
/* Size estimate of the atom of this period at the centre (a nucleus): the
 * minibrot is approximately nucleus + size * M. Returns 0 if it degenerates. */
unsigned nucleus_size(unsigned period) {
    nucleus_reset();
    Extended lambda = ext(1,0,0), beta = ext(1,0,0);
    for (unsigned j = 1; j < period; ++j) {
        orbit_step(cr_big,cr_sign,ci_big,ci_sign);
        Extended z = current_big();
        if (escape_magnitude(z) > 16) return 0;
        lambda = mul_ext(scale_ext(z,2),lambda);
        if (!lambda.r && !lambda.i) return 0;
        beta = add_ext(beta, nucleus_reciprocal(lambda));
    }
    Extended denominator = mul_ext(beta, mul_ext(lambda,lambda));
    if (!denominator.r && !denominator.i) return 0;
    nucleus_store(nucleus_reciprocal(denominator));
    return 1;
}

/* Shape estimate at a nucleus, from the derivatives of F = f_c^p at z = 0:
 * with z*(c) the cycle point and lambda = F_z(z*, c),
 *   lambda'  = F_zz F_c + F_zc,
 *   z*''     = 2 F_c F_zc + F_cc + F_zz F_c^2,
 *   lambda'' = F_zzz F_c^2 + 2 F_zzc F_c + F_zz z*'' + F_zcc.
 * Returns 0 if the orbit escapes or lambda' vanishes. */
unsigned nucleus_shape(unsigned period) {
    nucleus_reset();
    Extended one = ext(1,0,0), a = one, b = {0}, c3 = {0}, d = {0}, e = {0}, g = {0}, h = {0}, k = {0};
    for (unsigned n = 0; n < period; ++n) {
        Extended w = scale_ext(current_big(),2);
        Extended a1 = mul_ext(w,a);
        Extended b1 = add_ext(scale_ext(mul_ext(a,a),2), mul_ext(w,b));
        Extended c1 = add_ext(scale_ext(mul_ext(a,b),6), mul_ext(w,c3));
        Extended d1 = add_ext(mul_ext(w,d), one);
        Extended e1 = add_ext(scale_ext(mul_ext(d,d),2), mul_ext(w,e));
        Extended g1 = add_ext(scale_ext(mul_ext(a,d),2), mul_ext(w,g));
        Extended h1 = add_ext(scale_ext(add_ext(mul_ext(b,d), scale_ext(mul_ext(a,g),2)),2), mul_ext(w,h));
        Extended k1 = add_ext(scale_ext(add_ext(scale_ext(mul_ext(d,g),2), mul_ext(a,e)),2), mul_ext(w,k));
        a = a1; b = b1; c3 = c1; d = d1; e = e1; g = g1; h = h1; k = k1;
        orbit_step(cr_big,cr_sign,ci_big,ci_sign);
        if (escape_magnitude(current_big()) > 16) return 0;
    }
    Extended first = add_ext(mul_ext(b,d), g);
    if (!first.r && !first.i) return 0;
    Extended cycle = add_ext(add_ext(scale_ext(mul_ext(d,g),2), e), mul_ext(b, mul_ext(d,d)));
    Extended second = add_ext(add_ext(add_ext(mul_ext(c3, mul_ext(d,d)), scale_ext(mul_ext(h,d),2)), mul_ext(b,cycle)), k);
    nucleus_store(mul_ext(second, nucleus_reciprocal(mul_ext(first,first))));
    return 1;
}
