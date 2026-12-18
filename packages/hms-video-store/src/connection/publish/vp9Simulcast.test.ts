import {
  commonCodecs,
  simulcastCodecPreferences,
  singleEncodingMaxBitrate,
  usesLegacyVP9Encodings,
  VP9_SIMULCAST_SCALABILITY_MODE,
  vp9ScalabilityModeFromAnswer,
  vp9SimulcastParams,
  withVP9Bitrates,
  withVP9SimulcastMode,
  withVP9SingleBitrate,
} from './vp9Simulcast';
import { SimulcastLayer } from '../../interfaces/simulcast-layers';

const params = (mimeType: string | undefined, encodings: Array<Record<string, unknown>>) =>
  ({
    transactionId: 't',
    encodings,
    codecs: mimeType ? [{ mimeType, clockRate: 90000, payloadType: 98 }] : [],
    headerExtensions: [],
    rtcp: {},
  } as unknown as RTCRtpSendParameters);

const modes = (p?: RTCRtpSendParameters) =>
  p?.encodings.map(e => (e as RTCRtpEncodingParameters & { scalabilityMode?: string }).scalabilityMode);

describe('withVP9SimulcastMode', () => {
  it('sets L1T3 on every encoding of a VP9 simulcast sender', () => {
    const out = withVP9SimulcastMode(params('video/VP9', [{ rid: 'q' }, { rid: 'f' }]));
    expect(modes(out)).toEqual([VP9_SIMULCAST_SCALABILITY_MODE, VP9_SIMULCAST_SCALABILITY_MODE]);
  });

  it('fills an encoding that is missing a mode', () => {
    const out = withVP9SimulcastMode(params('video/VP9', [{ rid: 'q', scalabilityMode: 'L1T3' }, { rid: 'f' }]));
    expect(modes(out)).toEqual(['L1T3', 'L1T3']);
  });

  it.each([
    ['VP8 simulcast', params('video/VP8', [{ rid: 'q' }, { rid: 'f' }])],
    ['VP9 single encoding', params('video/VP9', [{}])],
    ['no negotiated codec yet', params(undefined, [{ rid: 'q' }, { rid: 'f' }])],
    [
      'already set',
      params('video/VP9', [
        { rid: 'q', scalabilityMode: 'L1T3' },
        { rid: 'f', scalabilityMode: 'L1T3' },
      ]),
    ],
  ])('leaves %s unchanged', (_name, p) => {
    expect(withVP9SimulcastMode(p)).toBeUndefined();
  });
});

describe('simulcastCodecPreferences', () => {
  const vp8 = { mimeType: 'video/VP8', clockRate: 90000 };
  const vp9 = { mimeType: 'video/VP9', clockRate: 90000, sdpFmtpLine: 'profile-id=0' };
  const caps = (...codecs: Array<Record<string, unknown>>) =>
    ({ codecs, headerExtensions: [] } as unknown as RTCRtpCapabilities);

  it('keeps VP9 when the browser can encode it as L1T3', () => {
    expect(simulcastCodecPreferences(caps(vp8, { ...vp9, scalabilityModes: ['L1T1', 'L1T3'] }))).toBeUndefined();
  });

  it('keeps VP9 when the browser does not report scalability modes (Chrome)', () => {
    expect(simulcastCodecPreferences(caps(vp8, vp9, { ...vp9, sdpFmtpLine: 'profile-id=2' }))).toBeUndefined();
  });

  it('drops every VP9 profile when the reported modes lack L1T3', () => {
    const p0 = { ...vp9, scalabilityModes: ['L1T1'] };
    const p2 = { ...vp9, sdpFmtpLine: 'profile-id=2', scalabilityModes: ['L1T1'] };
    expect(simulcastCodecPreferences(caps(vp8, p0, p2))).toEqual([vp8]);
  });

  it('drops VP9 on browsers with legacy VP9 encodings', () => {
    expect(simulcastCodecPreferences(caps(vp8, vp9), true)).toEqual([vp8]);
  });

  it('changes nothing without VP9 or capabilities', () => {
    expect(simulcastCodecPreferences(caps(vp8))).toBeUndefined();
    expect(simulcastCodecPreferences(null)).toBeUndefined();
  });
});

describe('commonCodecs', () => {
  it('keeps only codecs the receiver also has, matching fmtp', () => {
    const vp8 = { mimeType: 'video/VP8', clockRate: 90000 };
    const h264a = { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=42e01f' };
    const h264hw = { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=640c34' };
    const receiver = { codecs: [vp8, h264a], headerExtensions: [] } as unknown as RTCRtpCapabilities;
    expect(commonCodecs([vp8, h264a, h264hw], receiver)).toEqual([vp8, h264a]);
  });
});

describe('withVP9SimulcastMode copy', () => {
  it('does not mutate the input', () => {
    const input = params('video/VP9', [{ rid: 'q' }, { rid: 'f' }]);
    withVP9SimulcastMode(input);
    expect(modes(input)).toEqual([undefined, undefined]);
  });
});

describe('usesLegacyVP9Encodings', () => {
  it.each([
    [{ name: 'Chrome', major: '112' }, undefined, true],
    [{ name: 'Chrome', major: '113' }, undefined, false],
    [{ name: 'Chrome', major: '158' }, { name: 'macOS' }, false],
    [{ name: 'Safari', major: '18' }, undefined, true],
    [{ name: 'Mobile Safari', major: '18' }, undefined, true],
    [{ name: 'Chrome', major: '140' }, { name: 'iOS' }, true],
    [{ name: 'Firefox', major: '140' }, undefined, false],
  ])('%j on %j -> %s', (browser, os, expected) => {
    expect(usesLegacyVP9Encodings(browser, os)).toBe(expected);
  });
});

describe('withVP9Bitrates', () => {
  const layer = (rid: string, maxBitrate: number, vp9BitrateFactor?: number): SimulcastLayer => ({
    rid,
    scaleResolutionDownBy: rid === 'f' ? 1 : 4,
    maxBitrate,
    maxFramerate: 30,
    vp9BitrateFactor,
  });
  const bitrates = (p?: RTCRtpSendParameters) => p?.encodings.map(e => e.maxBitrate);

  it('scales each VP9 encoding from its layer', () => {
    const layers = [layer('q', 100_000, 0.7), layer('f', 700_000, 0.5)];
    const out = withVP9Bitrates(
      params('video/VP9', [
        { rid: 'q', maxBitrate: 100_000 },
        { rid: 'f', maxBitrate: 700_000 },
      ]),
      layers,
    );
    expect(bitrates(out)).toEqual([70_000, 350_000]);
  });

  it('does not compound on a repeated answer', () => {
    const layers = [layer('q', 100_000, 0.7), layer('f', 700_000)];
    const once = withVP9Bitrates(params('video/VP9', [{ rid: 'q', maxBitrate: 100_000 }, { rid: 'f' }]), layers);
    expect(once).toBeDefined();
    expect(withVP9Bitrates(once!, layers)).toBeUndefined();
  });

  it.each([
    ['VP8', 'video/VP8', [layer('q', 100_000, 0.7), layer('f', 700_000)]],
    ['no factor', 'video/VP9', [layer('q', 100_000), layer('f', 700_000)]],
    ['factor out of range', 'video/VP9', [layer('q', 100_000, 1.5), layer('f', 700_000, 0)]],
    ['no layers', 'video/VP9', []],
  ])('leaves %s unchanged', (_name, mime, layers) => {
    const p = params(mime as string, [
      { rid: 'q', maxBitrate: 100_000 },
      { rid: 'f', maxBitrate: 700_000 },
    ]);
    expect(withVP9Bitrates(p, layers as SimulcastLayer[])).toBeUndefined();
  });
});

describe('withVP9SingleBitrate', () => {
  const track = { maxBitrate: 700, vp9BitrateFactor: 0.7 };

  it('scales a single VP9 encoding from the track cap', () => {
    const out = withVP9SingleBitrate(params('video/VP9', [{ maxBitrate: 700_000 }]), track);
    expect(out?.encodings).toEqual([{ maxBitrate: 490_000 }]);
  });

  it('does not compound the factor on a repeated answer', () => {
    expect(withVP9SingleBitrate(params('video/VP9', [{ maxBitrate: 490_000 }]), track)).toBeUndefined();
  });

  it.each([
    ['VP8 sender', params('video/VP8', [{ maxBitrate: 700_000 }]), track],
    ['simulcast sender', params('video/VP9', [{ rid: 'q' }, { rid: 'f' }]), track],
    ['no factor', params('video/VP9', [{ maxBitrate: 700_000 }]), { maxBitrate: 700 }],
    ['factor above one', params('video/VP9', [{ maxBitrate: 700_000 }]), { maxBitrate: 700, vp9BitrateFactor: 1.5 }],
    ['unknown track', params('video/VP9', [{ maxBitrate: 700_000 }]), undefined],
  ])('leaves %s unchanged', (_, p, t) => {
    expect(withVP9SingleBitrate(p, t)).toBeUndefined();
  });

  it('routes single encodings through vp9SimulcastParams', () => {
    const out = vp9SimulcastParams(params('video/VP9', [{ maxBitrate: 700_000 }]), [], track);
    expect(out?.encodings).toEqual([{ maxBitrate: 490_000 }]);
  });
});

describe('singleEncodingMaxBitrate', () => {
  it('scales only VP9 with a valid factor', () => {
    expect(singleEncodingMaxBitrate(params('video/VP9', [{}]), 700, 0.7)).toBe(490_000);
    expect(singleEncodingMaxBitrate(params('video/VP8', [{}]), 700, 0.7)).toBe(700_000);
    expect(singleEncodingMaxBitrate(params('video/VP9', [{}]), 700, 0)).toBe(700_000);
    expect(singleEncodingMaxBitrate(params(undefined, [{}]), 700, 0.7)).toBe(700_000);
  });
});

describe('vp9ScalabilityModeFromAnswer', () => {
  const answer = (line: string) => `v=0\r\ns=-\r\nt=0 0\r\n${line}m=video 9 UDP/TLS/RTP/SAVPF 98\r\n`;

  it.each([
    ['L1T1', answer('a=x-hms-vp9-scalability-mode:L1T1\r\n')],
    ['L1T2', answer('a=x-hms-vp9-scalability-mode:L1T2\r\n')],
    ['L1T3', answer('a=x-hms-vp9-scalability-mode:L1T3\r\n')],
  ])('reads %s from the answer', (mode, sdp) => {
    expect(vp9ScalabilityModeFromAnswer(sdp)).toBe(mode);
  });

  it.each([
    ['no attribute (older SFU)', answer('')],
    ['a spatial mode a simulcast encoding cannot carry', answer('a=x-hms-vp9-scalability-mode:L3T3_KEY\r\n')],
    ['an unknown value', answer('a=x-hms-vp9-scalability-mode:bogus\r\n')],
    ['no sdp', undefined],
  ])('falls back to L1T3 for %s', (_, sdp) => {
    expect(vp9ScalabilityModeFromAnswer(sdp)).toBe(VP9_SIMULCAST_SCALABILITY_MODE);
  });
});
