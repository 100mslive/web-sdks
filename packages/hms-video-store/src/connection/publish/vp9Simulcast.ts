import { SimulcastLayer } from '../../interfaces/simulcast-layers';

type EncodingWithScalability = RTCRtpEncodingParameters & { scalabilityMode?: string };

const isVP9Sender = (params: RTCRtpSendParameters) => params.codecs?.[0]?.mimeType?.toLowerCase() === 'video/vp9';

const isValidFactor = (factor?: number): factor is number => !!factor && factor > 0 && factor <= 1;

/** A non-simulcast track's bitrate cap (kbps) and the VP9 factor for its source (video or screen). */
export interface VP9TrackBitrate {
  maxBitrate?: number;
  vp9BitrateFactor?: number;
}

export const VP9_SIMULCAST_SCALABILITY_MODE = 'L1T3';

const VP9_SIMULCAST_MODES = ['L1T1', 'L1T2', 'L1T3'];
const VP9_MODE_ATTRIBUTE = /^a=x-hms-vp9-scalability-mode:(\S+)\s*$/m;

/**
 * The VP9 simulcast mode the SFU sent in the answer, or L1T3 when it sent none (older SFU) or one a
 * simulcast encoding can't carry. Read from the raw SDP: browsers drop unknown attributes.
 */
export function vp9ScalabilityModeFromAnswer(sdp?: string): string {
  const mode = sdp?.match(VP9_MODE_ATTRIBUTE)?.[1];
  return mode && VP9_SIMULCAST_MODES.includes(mode) ? mode : VP9_SIMULCAST_SCALABILITY_MODE;
}

/**
 * Chrome encodes multi-encoding VP9 without a scalabilityMode as one stream on encodings[0],
 * which is our lowest layer. Returns a copy of params with mode on every encoding when that
 * applies, so each rid becomes its own simulcast stream; otherwise undefined.
 */
export function withVP9SimulcastMode(
  params: RTCRtpSendParameters,
  mode = VP9_SIMULCAST_SCALABILITY_MODE,
): RTCRtpSendParameters | undefined {
  const encodings = params.encodings as EncodingWithScalability[] | undefined;
  if (!encodings || encodings.length < 2) {
    return undefined;
  }
  if (!isVP9Sender(params)) {
    return undefined;
  }
  if (encodings.every(encoding => encoding.scalabilityMode === mode)) {
    return undefined;
  }
  return {
    ...params,
    encodings: encodings.map(encoding => ({ ...encoding, scalabilityMode: mode })),
  };
}

/**
 * Returns a copy of params with each VP9 simulcast encoding's maxBitrate set to its layer's
 * maxBitrate (bps) times vp9BitrateFactor, or undefined when nothing changes. Computed from
 * the layer, not the current value, so repeated answers don't compound the factor.
 */
export function withVP9Bitrates(
  params: RTCRtpSendParameters,
  layers: SimulcastLayer[],
): RTCRtpSendParameters | undefined {
  if (!params.encodings || params.encodings.length < 2 || !isVP9Sender(params)) {
    return undefined;
  }
  let changed = false;
  const encodings = params.encodings.map(encoding => {
    const layer = layers.find(l => l.rid === encoding.rid);
    const factor = layer?.vp9BitrateFactor;
    if (!layer || !factor || factor <= 0 || factor > 1) {
      return encoding;
    }
    const maxBitrate = Math.round(layer.maxBitrate * factor);
    if (encoding.maxBitrate === maxBitrate) {
      return encoding;
    }
    changed = true;
    return { ...encoding, maxBitrate };
  });
  return changed ? { ...params, encodings } : undefined;
}

/** maxBitrate (bps) for a single-encoding sender: kbps scaled by the factor when the sender is VP9. */
export function singleEncodingMaxBitrate(params: RTCRtpSendParameters, kbps: number, factor?: number): number {
  return isVP9Sender(params) && isValidFactor(factor) ? Math.round(kbps * 1000 * factor) : kbps * 1000;
}

/**
 * Returns a copy of params with a single VP9 encoding's maxBitrate set to the track's cap times
 * its vp9BitrateFactor, or undefined when nothing changes. Computed from the cap, not the
 * current value, so repeated answers don't compound the factor.
 */
export function withVP9SingleBitrate(
  params: RTCRtpSendParameters,
  track?: VP9TrackBitrate,
): RTCRtpSendParameters | undefined {
  if (params.encodings?.length !== 1 || !track?.maxBitrate || !isValidFactor(track.vp9BitrateFactor)) {
    return undefined;
  }
  const maxBitrate = singleEncodingMaxBitrate(params, track.maxBitrate, track.vp9BitrateFactor);
  if (!isVP9Sender(params) || params.encodings[0].maxBitrate === maxBitrate) {
    return undefined;
  }
  return { ...params, encodings: [{ ...params.encodings[0], maxBitrate }] };
}

/**
 * VP9 params for a sender in one copy, or undefined when unchanged: the mode and per-layer bitrates
 * for simulcast, the scaled track bitrate for a single encoding.
 */
export function vp9SimulcastParams(
  params: RTCRtpSendParameters,
  layers: SimulcastLayer[],
  track?: VP9TrackBitrate,
  mode = VP9_SIMULCAST_SCALABILITY_MODE,
): RTCRtpSendParameters | undefined {
  if (params.encodings?.length === 1) {
    return withVP9SingleBitrate(params, track);
  }
  const withMode = withVP9SimulcastMode(params, mode);
  return withVP9Bitrates(withMode || params, layers) || withMode;
}

type CodecWithScalability = RTCRtpCodecCapability & { scalabilityModes?: string[] };

const isVP9 = (codec: RTCRtpCodecCapability) => codec.mimeType.toLowerCase() === 'video/vp9';

/**
 * Whether the browser reads several VP9 encodings as legacy SVC (one stream) even with a
 * scalabilityMode on each: WebKit (Safari, every iOS browser) and Chrome before M113.
 */
export function usesLegacyVP9Encodings(browser: { name?: string; major?: string }, os?: { name?: string }): boolean {
  const name = browser.name?.toLowerCase() || '';
  if (name.includes('safari') || os?.name?.toLowerCase() === 'ios') {
    return true;
  }
  return name === 'chrome' && Number(browser.major) < 113;
}

/**
 * Codec preferences for a simulcast video transceiver: every sender codec except VP9 when the
 * browser can't send VP9 as simulcast (legacy encodings, or reported modes without L1T3),
 * otherwise undefined (no change). Chrome doesn't report scalabilityModes, so absence is unknown.
 */
export function simulcastCodecPreferences(
  capabilities: RTCRtpCapabilities | null | undefined,
  legacyEncodings = false,
): RTCRtpCodecCapability[] | undefined {
  const codecs = capabilities?.codecs || [];
  const vp9Modes = codecs.filter(isVP9).map(codec => (codec as CodecWithScalability).scalabilityModes);
  if (!vp9Modes.length) {
    return undefined;
  }
  const supported = vp9Modes.some(modes => !modes || modes.includes(VP9_SIMULCAST_SCALABILITY_MODE));
  return supported && !legacyEncodings ? undefined : codecs.filter(codec => !isVP9(codec));
}

const sameCodec = (a: RTCRtpCodecCapability, b: RTCRtpCodecCapability) =>
  a.mimeType.toLowerCase() === b.mimeType.toLowerCase() && (a.sdpFmtpLine || '') === (b.sdpFmtpLine || '');

/** Older Chrome validates codec preferences against receiver capabilities; keep only codecs in both. */
export function commonCodecs(
  preferences: RTCRtpCodecCapability[],
  receiver: RTCRtpCapabilities | null | undefined,
): RTCRtpCodecCapability[] {
  const received = receiver?.codecs || [];
  return preferences.filter(codec => received.some(r => sameCodec(codec, r)));
}
