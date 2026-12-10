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
 * Codec preferences for a simulcast video transceiver: undefined when the browser can encode VP9
 * simulcast (L1T3), otherwise every sender codec except VP9 so the offer falls back to VP8.
 */
export function simulcastCodecPreferences(
  capabilities: RTCRtpCapabilities | null | undefined,
): RTCRtpCodecCapability[] | undefined {
  const codecs = capabilities?.codecs;
  if (!codecs?.some(isVP9)) {
    return undefined;
  }
  const supported = codecs.some(
    codec => isVP9(codec) && (codec as CodecWithScalability).scalabilityModes?.includes(VP9_SIMULCAST_SCALABILITY_MODE),
  );
  return supported ? undefined : codecs.filter(codec => !isVP9(codec));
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
