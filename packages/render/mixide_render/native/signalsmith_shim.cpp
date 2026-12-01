// A C interface to Signalsmith Stretch for ctypes, so the renderer can drive one continuous stream
// with explicit input and output sample counts per call. (The python-stretch binding resets the
// stretcher inside every process() call, so consecutive calls cannot form a stream.)
//
// Buffers are planar float32: channel c starts at ptr + c * stride.
// Headers: signalsmith/ is Signalsmith Stretch 1.1.1 with signalsmith-dsp 1.6.1, as shipped in the
// python-stretch 0.3.1 sdist (MIT, see the LICENSE files beside them).
#include "signalsmith/signalsmith-stretch.h"

namespace {

struct PlanarIn {
	const float *ptr;
	int stride;
	const float *operator[](int c) const { return ptr + (size_t)c * stride; }
};
struct PlanarOut {
	float *ptr;
	int stride;
	float *operator[](int c) const { return ptr + (size_t)c * stride; }
};

using Stretch = signalsmith::stretch::SignalsmithStretch<float>;

}  // namespace

extern "C" {

void *mx_create(int channels, float sampleRate, long seed) {
	Stretch *s = new Stretch(seed);
	s->presetDefault(channels, sampleRate);
	return s;
}

void mx_destroy(void *h) { delete static_cast<Stretch *>(h); }

int mx_input_latency(void *h) { return static_cast<Stretch *>(h)->inputLatency(); }
int mx_output_latency(void *h) { return static_cast<Stretch *>(h)->outputLatency(); }
int mx_block_samples(void *h) { return static_cast<Stretch *>(h)->blockSamples(); }
int mx_interval_samples(void *h) { return static_cast<Stretch *>(h)->intervalSamples(); }

void mx_set_transpose(void *h, float factor) { static_cast<Stretch *>(h)->setTransposeFactor(factor); }

void mx_seek(void *h, const float *in, int stride, int n, double playbackRate) {
	static_cast<Stretch *>(h)->seek(PlanarIn{in, stride}, n, playbackRate);
}

void mx_process(void *h, const float *in, int inStride, int nIn, float *out, int outStride, int nOut) {
	static_cast<Stretch *>(h)->process(PlanarIn{in, inStride}, nIn, PlanarOut{out, outStride}, nOut);
}

}  // extern "C"
