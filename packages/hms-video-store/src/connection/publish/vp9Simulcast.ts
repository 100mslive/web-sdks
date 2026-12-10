type EncodingWithScalability = RTCRtpEncodingParameters & { scalabilityMode?: string };

export const VP9_SIMULCAST_SCALABILITY_MODE = 'L1T3';

/**
 * Chrome encodes multi-encoding VP9 without a scalabilityMode as one stream on encodings[0],
 * which is our lowest layer. Returns a copy of params with L1T3 on every encoding when that
 * applies, so each rid becomes its own simulcast stream; otherwise undefined.
 */
export function withVP9SimulcastMode(params: RTCRtpSendParameters): RTCRtpSendParameters | undefined {
  const encodings = params.encodings as EncodingWithScalability[] | undefined;
  if (!encodings || encodings.length < 2) {
    return undefined;
  }
  if (params.codecs?.[0]?.mimeType?.toLowerCase() !== 'video/vp9') {
    return undefined;
  }
  if (encodings.every(encoding => encoding.scalabilityMode)) {
    return undefined;
  }
  return {
    ...params,
    encodings: encodings.map(encoding => ({ ...encoding, scalabilityMode: VP9_SIMULCAST_SCALABILITY_MODE })),
  };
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
