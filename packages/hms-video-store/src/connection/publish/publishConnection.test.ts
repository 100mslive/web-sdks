import { IPublishConnectionObserver } from './IPublishConnectionObserver';
import HMSPublishConnection from './publishConnection';
import { VP9TrackBitrate } from './vp9Simulcast';
import { SimulcastLayer } from '../../interfaces/simulcast-layers';
import { HMSLocalTrack } from '../../media/tracks';
import JsonRpcSignal from '../../signal/jsonrpc';

type Encoding = RTCRtpEncodingParameters & { scalabilityMode?: string };

const sender = (mimeType: string, encodings: Encoding[]) => {
  const s = {
    track: { id: mimeType },
    getParameters: jest.fn(() => ({ encodings, codecs: [{ mimeType }] })),
    setParameters: jest.fn(async () => undefined),
  };
  return s;
};

let getSenders: jest.Mock;
const native = {
  createDataChannel: () => ({ close: jest.fn() }),
  setRemoteDescription: jest.fn(async () => undefined),
  addIceCandidate: jest.fn(async () => undefined),
  remoteDescription: null,
  signalingState: 'stable',
  getSenders: () => getSenders(),
};
(global as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = function RTCPeerConnectionStub() {
  return native;
};

const connect = (layers: SimulcastLayer[] = [], tracks: Record<string, VP9TrackBitrate> = {}) =>
  new HMSPublishConnection(
    { trickle: jest.fn() } as unknown as JsonRpcSignal,
    {},
    {} as unknown as IPublishConnectionObserver,
    () => layers,
    id => tracks[id],
  );

describe('HMSPublishConnection VP9 simulcast', () => {
  it('sets L1T3 on VP9 simulcast senders after the answer and leaves VP8 alone', async () => {
    const vp9 = sender('video/VP9', [{ rid: 'q' }, { rid: 'f' }]);
    const vp8 = sender('video/VP8', [{ rid: 'q' }, { rid: 'f' }]);
    getSenders = jest.fn(() => [vp9, vp8]);
    await connect().setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp: '' });
    expect(vp9.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({
        encodings: [
          { rid: 'q', scalabilityMode: 'L1T3' },
          { rid: 'f', scalabilityMode: 'L1T3' },
        ],
      }),
    );
    expect(vp8.setParameters).not.toHaveBeenCalled();
  });

  it('uses the scalability mode the SFU sent in the answer', async () => {
    const vp9 = sender('video/VP9', [{ rid: 'q' }, { rid: 'f' }]);
    getSenders = jest.fn(() => [vp9]);
    const sdp = 'v=0\r\ns=-\r\nt=0 0\r\na=x-hms-vp9-scalability-mode:L1T1\r\nm=video 9 UDP/TLS/RTP/SAVPF 98\r\n';
    await connect().setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp });
    expect(vp9.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({
        encodings: [
          { rid: 'q', scalabilityMode: 'L1T1' },
          { rid: 'f', scalabilityMode: 'L1T1' },
        ],
      }),
    );
  });

  it('switches senders already on another mode to the answered one', async () => {
    const vp9 = sender('video/VP9', [
      { rid: 'q', scalabilityMode: 'L1T3' },
      { rid: 'f', scalabilityMode: 'L1T3' },
    ]);
    getSenders = jest.fn(() => [vp9]);
    const sdp = 't=0 0\r\na=x-hms-vp9-scalability-mode:L1T2\r\n';
    await connect().setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp });
    expect(vp9.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({
        encodings: [
          { rid: 'q', scalabilityMode: 'L1T2' },
          { rid: 'f', scalabilityMode: 'L1T2' },
        ],
      }),
    );
  });

  it('sets L1T3 and the scaled bitrate in one call', async () => {
    const vp9 = sender('video/VP9', [
      { rid: 'q', maxBitrate: 100_000 },
      { rid: 'f', maxBitrate: 700_000 },
    ]);
    getSenders = jest.fn(() => [vp9]);
    const layers = [
      { rid: 'q', scaleResolutionDownBy: 4, maxBitrate: 100_000, maxFramerate: 30, vp9BitrateFactor: 0.7 },
      { rid: 'f', scaleResolutionDownBy: 1, maxBitrate: 700_000, maxFramerate: 30 },
    ];
    await connect(layers).setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp: '' });
    expect(vp9.setParameters).toHaveBeenCalledTimes(1);
    expect(vp9.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({
        encodings: [
          { rid: 'q', maxBitrate: 70_000, scalabilityMode: 'L1T3' },
          { rid: 'f', maxBitrate: 700_000, scalabilityMode: 'L1T3' },
        ],
      }),
    );
  });

  it('does not fail the negotiation when getSenders throws', async () => {
    getSenders = jest.fn(() => {
      throw new Error('under load');
    });
    await expect(
      connect().setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp: '' }),
    ).resolves.toBeUndefined();
  });

  it('keeps going to the next sender when setParameters rejects', async () => {
    const bad = sender('video/VP9', [{ rid: 'q' }, { rid: 'f' }]);
    bad.setParameters.mockRejectedValueOnce(new Error('InvalidModificationError'));
    const good = sender('video/VP9', [{ rid: 'q' }, { rid: 'f' }]);
    getSenders = jest.fn(() => [bad, good]);
    await expect(
      connect().setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp: '' }),
    ).resolves.toBeUndefined();
    expect(good.setParameters).toHaveBeenCalled();
  });

  it('scales a non-simulcast VP9 sender by its source factor in one call', async () => {
    const camera = sender('video/VP9', [{ maxBitrate: 700_000 }]);
    const vp8 = sender('video/VP8', [{ maxBitrate: 700_000 }]);
    vp8.track.id = 'vp8';
    getSenders = jest.fn(() => [camera, vp8]);
    const tracks = {
      'video/VP9': { maxBitrate: 700, vp9BitrateFactor: 0.7 },
      vp8: { maxBitrate: 700, vp9BitrateFactor: 0.7 },
    };
    await connect([], tracks).setRemoteDescriptionAndDrainCandidates({ type: 'answer', sdp: '' });
    expect(camera.setParameters).toHaveBeenCalledTimes(1);
    expect(camera.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({ encodings: [{ maxBitrate: 490_000 }] }),
    );
    expect(vp8.setParameters).not.toHaveBeenCalled();
  });

  it('keeps the VP9 factor when track settings change after negotiation', async () => {
    const camera = sender('video/VP9', [{ maxBitrate: 490_000 }]);
    getSenders = jest.fn(() => [camera]);
    const track = { trackId: 't', settings: { maxBitrate: 800 }, getTrackIDBeingSent: () => 'video/VP9' };
    await connect([], { 'video/VP9': { maxBitrate: 800, vp9BitrateFactor: 0.7 } }).setMaxBitrateAndFramerate(
      track as unknown as HMSLocalTrack,
    );
    expect(camera.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({ encodings: [{ maxBitrate: 560_000 }] }),
    );
  });
});
