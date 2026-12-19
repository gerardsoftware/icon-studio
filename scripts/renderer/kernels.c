// Blur and shadow filters ported from Liquid Composer 2.1.0, MIT License,
// Copyright (c) 2026 Eddu. See THIRD_PARTY_NOTICES.md.
// A SIMD lane holds either one of four mask pixels or one RGBA channel.
// Accumulate in doubles and round to float only after each pass.
typedef float F4 __attribute__((vector_size(16), aligned(1)));
typedef float F2 __attribute__((vector_size(8), aligned(1)));
typedef double D2 __attribute__((vector_size(16)));
static inline D2 read2(const float *p) {
  return __builtin_convertvector(*(const F2 *)p, D2);
}
static inline void write2(float *p, D2 sum) {
  *(F2 *)p = __builtin_convertvector(sum, F2);
}
static inline int min(int a, int b) { return a < b ? a : b; }
static inline int max(int a, int b) { return a > b ? a : b; }

static void convolve(float *src, float *dst, int count, int step, int radius,
                     const float *w) {
  for (int i = 0; i < count; i += 4 / step) {
    int start = i - radius, end = i + radius + 1;
    for (int c = 0; c < step; c += 4) {
      D2 a = {0, 0}, b = {0, 0};
      for (int j = start; j < end; j++) {
        double weight = w[j - i + radius];
        const float *p = src + j * step + c;
        a += read2(p) * weight;
        b += read2(p + 2) * weight;
      }
      write2(dst + i * step + c, a);
      write2(dst + i * step + c + 2, b);
    }
  }
}
static void box(float *src, float *dst, int length, int width) {
  int r = width / 2;
  double inv = 1.0 / width;
  double sum = 0;
  for (int i = 0; i <= r && i < length; i++)
    sum += src[i];
  for (int i = 0; i < length; i++) {
    dst[i] = sum * inv;
    if (i + r + 1 < length)
      sum += src[i + r + 1];
    if (i >= r)
      sum -= src[i - r];
  }
}
// Slide one window over all four channels, preserving the scalar addition
// order. Fetch each pixel once, including on strided vertical passes.
static void boxRGBA(const float *src, float *dst, int length, int width) {
  int r = width / 2;
  double inv = 1.0 / width;
  D2 a = {0, 0}, b = {0, 0};
  for (int i = 0; i <= r && i < length; i++) {
    a += read2(src + 4 * i);
    b += read2(src + 4 * i + 2);
  }
  for (int i = 0; i < length; i++) {
    write2(dst + 4 * i, a * inv);
    write2(dst + 4 * i + 2, b * inv);
    if (i + r + 1 < length) {
      const float *p = src + 4 * (i + r + 1);
      a += read2(p);
      b += read2(p + 2);
    }
    if (i >= r) {
      const float *p = src + 4 * (i - r);
      a -= read2(p);
      b -= read2(p + 2);
    }
  }
}

void blur(float *data, int cols, int rows, int channels, int radius,
          float *weights, int w0, int w1, int w2) {
  int stride = cols * channels;
  float *a = data + stride * rows + 48,
        *b = a + max(stride, rows * channels) + 64;
  for (int j = 1; j <= 40; j++)
    a[-j] = 0;
  for (int axis = 0; axis < 2; axis++) {
    int count = axis ? cols : rows, length = axis ? rows : cols;
    int step = axis ? stride : channels;
    for (int i = 0; i < count; i++) {
      float *p = data + i * (axis ? channels : stride);
      if (radius) {
        for (int j = 0; j < 40; j++)
          a[length * channels + j] = 0;
        if (channels == 1) {
          for (int j = 0; j < length; j++)
            a[j] = p[j * step];
        } else {
          for (int j = 0; j < length; j++)
            *(F4 *)(a + 4 * j) = *(F4 *)(p + j * step);
        }
        convolve(a, b, length, channels, radius, weights);
        if (channels == 1) {
          for (int j = 0; j < length; j++)
            p[j * step] = b[j];
          continue;
        }
        for (int j = 0; j < length; j++)
          *(F4 *)(p + j * step) = *(F4 *)(b + 4 * j);
      } else if (channels == 4) {
        for (int j = 0; j < length; j++)
          *(F4 *)(a + 4 * j) = *(F4 *)(p + j * step);
        boxRGBA(a, b, length, w0);
        boxRGBA(b, a, length, w1);
        boxRGBA(a, b, length, w2);
        for (int j = 0; j < length; j++)
          *(F4 *)(p + j * step) = *(F4 *)(b + 4 * j);
      } else {
        for (int j = 0; j < length; j++)
          a[j] = p[j * step];
        box(a, b, length, w0);
        box(b, a, length, w1);
        box(a, b, length, w2);
        for (int j = 0; j < length; j++)
          p[j * step] = b[j];
      }
    }
  }
}

// A summed area table skips pixels far enough inside the artwork that
// no ring sample can reach the exterior. The input includes a halo on
// every side for the bilinear samples.
void ring(float *outside, int stride, int height, int *offset, double *fx,
          double *fy, int count, int reach, float *alpha, int side, int x0,
          int y0, double *sat) {
  int width = stride + 1;
  for (int i = 0; i < width; i++)
    sat[i] = 0;
  for (int y = 0; y < height; y++) {
    double sum = 0;
    double *row = sat + (y + 1) * width;
    row[0] = 0;
    for (int x = 0; x < stride; x++) {
      sum += outside[y * stride + x];
      row[x + 1] = row[x + 1 - width] + sum;
    }
  }
  int span = 2 * reach + 1;
  for (int y = 0; y <= height - span; y++) {
    float *line = alpha + (y0 + y) * side + x0;
    const double *top = sat + y * width, *bottom = top + span * width;
    for (int x = 0; x <= stride - span; x++) {
      if (line[x] <= 0)
        continue;
      if (bottom[x + span] - top[x + span] - bottom[x] + top[x] <= 1e-6) {
        line[x] = 0;
        continue;
      }
      const float *base = outside + (y + reach) * stride + x + reach;
      double clear = 1.0 - base[0];
      // Below half an ulp the final subtraction rounds to 1.
      for (int k = 1; k < count && clear > 0x1p-54; k++) {
        const float *s = base + offset[k];
        double dx = fx[k], dy = fy[k];
        clear *= 1.0 - (s[0] * (1 - dx) * (1 - dy) + s[1] * dx * (1 - dy) +
                        s[stride] * (1 - dx) * dy + s[stride + 1] * dx * dy);
      }
      line[x] *= 1 - clear;
    }
  }
}

// Both axes use the same ordered float weights and double accumulation.
// Only the rows in the current vertical filter window need to stay live.
static inline void sample(const float *p, int step, const float *weights,
                          int count, float *dst) {
  D2 a = {0, 0}, b = {0, 0};
  for (int i = 0; i < count; i++) {
    double w = weights[i];
    a += read2(p + i * step) * w;
    b += read2(p + i * step + 2) * w;
  }
  write2(dst, a);
  write2(dst + 2, b);
}

void resize(const unsigned char *src, int stride, int width, int height,
            const int *xs, int xtaps, const int *ys, int ytaps,
            float *row, float *out, int begin, int end) {
  const int *xc = xs + width, *yc = ys + height;
  const float *xw = (const float *)(xc + width), *yw = (const float *)(yc + height);
  float *ring = row + 4 * stride;
  int next = begin ? ys[begin - 1] + yc[begin - 1] : 0;
  const double unit = 1.0 / 255;
  for (int y = begin; y < end; y++) {
    for (; next < ys[y] + yc[y]; next++) {
      const unsigned char *input = src + next * stride * 4;
      for (int i = 0; i < stride * 4; i += 4) {
        double alpha = input[i + 3] * unit;
        double scale = alpha * unit;
        row[i] = input[i] * scale;
        row[i + 1] = input[i + 1] * scale;
        row[i + 2] = input[i + 2] * scale;
        row[i + 3] = alpha;
      }
      float *line = ring + (next % ytaps) * width * 4;
      for (int x = 0; x < width; x++)
        sample(row + xs[x] * 4, 4, xw + x * xtaps, xc[x], line + x * 4);
    }
    int first = ys[y] % ytaps;
    for (int x = 0; x < width; x++) {
      D2 a = {0, 0}, b = {0, 0};
      int slot = first;
      for (int i = 0; i < yc[y]; i++) {
        const float *p = ring + (slot * width + x) * 4;
        double w = yw[y * ytaps + i];
        a += read2(p) * w;
        b += read2(p + 2) * w;
        if (++slot == ytaps) slot = 0;
      }
      write2(out, a);
      write2(out + 2, b);
      out += 4;
    }
  }
}
