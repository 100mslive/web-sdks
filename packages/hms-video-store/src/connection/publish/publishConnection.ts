import { IPublishConnectionObserver } from './IPublishConnectionObserver';
import { vp9SimulcastParams } from './vp9Simulcast';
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

  constructor(
    signal: JsonRpcSignal,
    config: RTCConfiguration,
    observer: IPublishConnectionObserver,
    getVideoLayers: () => SimulcastLayer[] = () => [],
  ) {
    super(HMSConnectionRole.Publish, signal);
    this.observer = observer;
    this.getVideoLayers = getVideoLayers;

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
    await this.enableVP9Simulcast();
  }

  close() {
    super.close();
    this.channel.close();
  }

  /** Runs after every answer: the codec is only known once negotiated, and new senders can appear. */
  private async enableVP9Simulcast() {
    let senders: RTCRtpSender[];
    try {
      senders = this.nativeConnection.getSenders();
    } catch (error) {
      HMSLogger.w(this.TAG, 'getSenders failed, VP9 simulcast not checked', error);
      return;
    }
    for (const sender of senders) {
      try {
        const params = vp9SimulcastParams(sender.getParameters(), this.getVideoLayers());
        if (params) {
          await sender.setParameters(params);
          HMSLogger.d(this.TAG, `VP9 simulcast enabled for track ${sender.track?.id}`);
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
