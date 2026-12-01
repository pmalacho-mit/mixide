import numpy as np, time
import python_stretch.Signalsmith as S
import pylibrb
pylibrb.set_default_logging_level(0)
from pylibrb import RubberBandStretcher, Option

SR = 44100; DUR = 30.0; BPM = 120.0; F0 = 220.0
t = np.arange(int(SR*DUR))/SR
tone = sum(np.sin(2*np.pi*F0*k*t)/k for k in (1,2,3,4)) * 0.15
clicks = np.zeros_like(t); beat = 60/BPM
for b in np.arange(0, DUR, beat):
    i = int(b*SR); n = int(0.03*SR)
    clicks[i:i+n] += np.sin(2*np.pi*60*np.arange(n)/SR)*np.exp(-np.arange(n)/(0.006*SR))*0.8  # kick-ish
x = (tone + clicks).astype(np.float32)
stereo = np.stack([x, x])

def peak_hz(y, lo=150, hi=400):
    y = y[len(y)//4: 3*len(y)//4]; w = np.hanning(len(y))
    sp = np.abs(np.fft.rfft(y*w)); f = np.fft.rfftfreq(len(y), 1/SR)
    m = (f>lo)&(f<hi); return f[m][np.argmax(sp[m])]
def bpm_of(y):
    from scipy.signal import butter, sosfiltfilt, find_peaks
    lp = sosfiltfilt(butter(4, 110, 'low', fs=SR, output='sos'), y)
    env = np.abs(lp); pk,_ = find_peaks(env, height=0.3*env.max(), distance=int(0.25*SR))
    return 60/np.median(np.diff(pk)/SR)
def report(name, y, secs):
    print(f"{name:34s} dur={y.shape[-1]/SR:6.2f}s  tempo={bpm_of(y[0]):6.2f}  f0={peak_hz(y[0]):7.2f}Hz  speed={DUR/secs:5.0f}x realtime")

print(f"{'input':34s} dur={DUR:6.2f}s  tempo={bpm_of(x):6.2f}  f0={peak_hz(x):7.2f}Hz")
print("targets: tempo 128.00 keeps 220.00Hz | +3 st -> %.2fHz keeps 120.00" % (F0*2**(3/12)))

# --- Signalsmith
def ss(time_factor=1.0, semis=0.0):
    st = S.Stretch(); st.preset(2, SR); st.setTimeFactor(time_factor); st.setTransposeSemitones(semis)
    t0=time.time(); y = st.process(stereo); return y, time.time()-t0
y,s = ss(time_factor=128/120); report("signalsmith tempo 120->128", y, s)
y,s = ss(semis=3); report("signalsmith pitch +3 st", y, s)
y,s = ss(time_factor=128/120, semis=3); report("signalsmith both", y, s)

# --- Rubber Band (R3 'finer' engine, offline)
def rb(time_ratio=1.0, pitch=1.0, opts=Option.PROCESS_OFFLINE|Option.ENGINE_FINER):
    st = RubberBandStretcher(SR, 2, opts, time_ratio, pitch)
    t0=time.time(); st.set_expected_input_duration(stereo.shape[1]); out=[]; B=8192; N=stereo.shape[1]
    for i in range(0,N,B): st.study(stereo[:, i:i+B], i+B>=N)
    for i in range(0,N,B):
        st.process(stereo[:, i:i+B], i+B>=N)
        while st.available() > 0: out.append(st.retrieve(st.available()))
    return np.concatenate(out, axis=1), time.time()-t0
y,s = rb(time_ratio=120/128); report("rubberband R3 tempo 120->128", y, s)
y,s = rb(pitch=2**(3/12)); report("rubberband R3 pitch +3 st", y, s)
y,s = rb(time_ratio=120/128, pitch=2**(3/12), opts=Option.PROCESS_OFFLINE|Option.ENGINE_FASTER); report("rubberband R2 both", y, s)

# --- gradual pitch glide 0 -> +3 st over the whole clip (block-wise automation), Rubber Band realtime mode
st = RubberBandStretcher(SR, 2, Option.PROCESS_REALTIME|Option.ENGINE_FINER|Option.PitchHighConsistency)
blk = 1024; out=[]; t0=time.time(); N=stereo.shape[1]
for i in range(0, N, blk):
    st.pitch_scale = 2**(3*(i/N)/12)
    st.process(stereo[:, i:i+blk], i+blk>=N)
    if st.available()>0: out.append(st.retrieve(st.available()))
y = np.concatenate(out, axis=1); s=time.time()-t0
def f_at(y, sec, win=1.0):
    seg = y[int(sec*SR):int((sec+win)*SR)]; sp = np.abs(np.fft.rfft(seg*np.hanning(len(seg)), 8*len(seg))); f=np.fft.rfftfreq(8*len(seg),1/SR)
    m=(f>150)&(f<400); return f[m][np.argmax(sp[m])]
print(f"rubberband glide 0->+3 st: dur={y.shape[1]/SR:.2f}s tempo={bpm_of(y[0]):.2f}  f0 @1s={f_at(y[0],1):.1f} @15s={f_at(y[0],14.5):.1f} @29s={f_at(y[0],28.5):.1f}  (expect ~221, ~240, ~260)  speed={DUR/s:.0f}x")
