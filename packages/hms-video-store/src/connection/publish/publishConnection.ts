import { IPublishConnectionObserver } from './IPublishConnectionObserver';
import {
  singleEncodingMaxBitrate,
  vp9ScalabilityModeFromAnswer,
  vp9SimulcastParams,
  VP9TrackBitrate,
} from './vp9Simulcast';
import { SimulcastLayer } from '../../interfaces/simulcast-layers';
import JsonRpcSignal from '../../signal/jsonrpc';
import { API_DATA_CHANNEL } from '../../utils/constants';
import HMSLogger from '../../utils/logger';
import HMSConnection from '../HMSConnection';
import { HMSConnectionRole } from '../model';

export default class HMSPublishConnection extends HMSConnection {
  private readonly TAG = '[HMSPublishConnection]';
  protected readonly observer: IPublishConnectionObserver;
  readonly nativeConnection: RTCPeerConnection;
  readonly channel: RTCDataChannel;
  private readonly getVideoLayers: () => SimulcastLayer[];
  private readonly getVP9TrackBitrate: (nativeTrackId: string) => VP9TrackBitrate | undefined;

  constructor(
    signal: JsonRpcSignal,
    config: RTCConfiguration,
    observer: IPublishConnectionObserver,
    getVideoLayers: () => SimulcastLayer[] = () => [],
    getVP9TrackBitrate: (nativeTrackId: string) => VP9TrackBitrate | undefined = () => undefined,
  ) {
    super(HMSConnectionRole.Publish, signal);
    this.observer = observer;
    this.getVideoLayers = getVideoLayers;
    this.getVP9TrackBitrate = getVP9TrackBitrate;

    this.nativeConnection = new RTCPeerConnection(config);
    this.channel = this.nativeConnection.createDataChannel(API_DATA_CHANNEL, {
      protocol: 'SCTP',
    });
    this.channel.onerror = ev => HMSLogger.e(this.TAG, `publish data channel onerror ${ev}`, ev);

    this.nativeConnection.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.observer.onIceCandidate(candidate);
        signal.trickle(this.role, candidate);
      }
    };

    this.nativeConnection.oniceconnectionstatechange = () => {
      this.observer.onIceConnectionChange(this.nativeConnection.iceConnectionState);
    };

    this.nativeConnection.onconnectionstatechange = () => {
      this.observer.onConnectionStateChange(this.nativeConnection.connectionState);

      // here it replaces the original listener if already present and
      // handles cases where sctp transport is reinitialised
      if (this.nativeConnection.sctp) {
        this.nativeConnection.sctp.transport.onstatechange = () => {
          this.observer.onDTLSTransportStateChange(this.nativeConnection.sctp?.transport.state);
        };
        this.nativeConnection.sctp.transport.onerror = (event: Event) => {
          this.observer.onDTLSTransportError(
            new Error((event as RTCErrorEvent)?.error?.errorDetail) || 'DTLS Transport failed',
          );
        };
      }
    };
  }

  /** Every publish answer lands here; the VP9 step runs after the drain and never fails the negotiation. */
  async setRemoteDescriptionAndDrainCandidates(description: RTCSessionDescriptionInit): Promise<void> {
    await super.setRemoteDescriptionAndDrainCandidates(description);
    await this.enableVP9Simulcast(vp9ScalabilityModeFromAnswer(description.sdp));
  }

  close() {
    super.close();
    this.channel.close();
  }

  /** Keeps the VP9 factor when track settings change after negotiation. */
  protected singleEncodingMaxBitrate(params: RTCRtpSendParameters, trackIdBeingSent: string, kbps: number): number {
    return singleEncodingMaxBitrate(params, kbps, this.getVP9TrackBitrate(trackIdBeingSent)?.vp9BitrateFactor);
  }

  /** Runs after every answer: the codec is only known once negotiated, and new senders can appear. */
  private async enableVP9Simulcast(mode: string) {
    let senders: RTCRtpSender[];
    try {
      senders = this.nativeConnection.getSenders();
    } catch (error) {
      HMSLogger.w(this.TAG, 'getSenders failed, VP9 simulcast not checked', error);
      return;
    }
    for (const sender of senders) {
      try {
        const track = sender.track ? this.getVP9TrackBitrate(sender.track.id) : undefined;
        const params = vp9SimulcastParams(sender.getParameters(), this.getVideoLayers(), track, mode);
        if (params) {
          await sender.setParameters(params);
          HMSLogger.d(this.TAG, `VP9 simulcast enabled for track ${sender.track?.id} with ${mode}`);
        }
      } catch (error) {
        HMSLogger.w(this.TAG, `enabling VP9 simulcast failed for track ${sender.track?.id}`, error);
      }
    }
  }

  initAfterJoin() {
    this.nativeConnection.onnegotiationneeded = async () => {
      HMSLogger.d(this.TAG, `onnegotiationneeded`);
      await this.observer.onRenegotiationNeeded();
    };
  }
}
