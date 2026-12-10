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
 * Codec preferences for a simulcast video transceiver: every sender codec except VP9 when the
 * browser reports VP9 scalability modes without L1T3, otherwise undefined (no change). Chrome
 * doesn't report scalabilityModes in capabilities, so absence means unknown, not unsupported.
 */
export function simulcastCodecPreferences(
  capabilities: RTCRtpCapabilities | null | undefined,
): RTCRtpCodecCapability[] | undefined {
  const codecs = capabilities?.codecs || [];
  const vp9Modes = codecs.filter(isVP9).map(codec => (codec as CodecWithScalability).scalabilityModes);
  if (!vp9Modes.length || vp9Modes.some(modes => !modes || modes.includes(VP9_SIMULCAST_SCALABILITY_MODE))) {
    return undefined;
  }
  return codecs.filter(codec => !isVP9(codec));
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
