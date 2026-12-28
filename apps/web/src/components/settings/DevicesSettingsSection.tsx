import { useCallback, useEffect, useRef, useState } from "react";
import {
  createDeviceBinding,
  describeApiError,
  fetchDevices,
  revokeDevice,
  type DeviceBinding,
  type GatewayIdentity,
} from "../../lib/api";
import { useClipboardCopy } from "../../lib/useClipboardCopy";
import type { PanelConfig } from "../../lib/config";
import { getDeviceLabel } from "../../lib/session-tree";
import type { DeviceRecord } from "../../lib/types";
import { Confirm } from "../Confirm";
import { DevicesIcon } from "../settings-constants";
import { SectionErrorBanner } from "./SectionErrorBanner";

function deviceFriendlyName(device: DeviceRecord): string {
  return getDeviceLabel(device.device_id, { device_name: device.display_name });
}

export interface DevicesSettingsSectionProps {
  config: PanelConfig;
  identity: GatewayIdentity;
  devices: DeviceRecord[] | undefined;
  initialError?: string | undefined;
  onDevicesChange: (devices: DeviceRecord[]) => void;
}

export function DevicesSettingsSection({
  config,
  identity,
  devices,
  initialError,
  onDevicesChange,
}: DevicesSettingsSectionProps) {
  const [binding, setBinding] = useState<DeviceBinding | undefined>(undefined);
  const {
    copied: bindingCopied,
    copy: copyBindingText,
    reset: resetBindingCopied,
  } = useClipboardCopy({
    resetMs: 0,
    defaultAnnouncement: "已复制一次性绑定码",
  });
  const [bindingBusy, setBindingBusy] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(devices === undefined);
  const [devicesLoadError, setDevicesLoadError] = useState<string | undefined>(
    devices === undefined ? initialError : undefined,
  );
  const [deviceActionError, setDeviceActionError] = useState<
    string | undefined
  >(undefined);
  const [pendingRevoke, setPendingRevoke] = useState<DeviceRecord | undefined>(
    undefined,
  );
  const [revokingDevice, setRevokingDevice] = useState<string | undefined>(
    undefined,
  );

  const knownDeviceIdsRef = useRef<Set<string>>(new Set());
  const initializedKnownRef = useRef(false);
  const devicesRef = useRef(devices);
  const bindingRef = useRef(binding);
  const pollInFlightRef = useRef(false);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  devicesRef.current = devices;
  bindingRef.current = binding;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      pollInFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      pollInFlightRef.current = false;
    };
  }, [config, identity]);

  useEffect(() => {
    if (devices !== undefined) {
      knownDeviceIdsRef.current = new Set(
        devices.filter((d) => !d.revoked).map((d) => d.device_id),
      );
      initializedKnownRef.current = true;
      setDevicesLoadError(undefined);
      setDevicesLoading(false);
    } else if (initialError !== undefined) {
      setDevicesLoadError(initialError);
    }
  }, [devices, initialError]);

  const loadDevices = useCallback(
    async (mode: "initial" | "retry" | "background") => {
      if (!mountedRef.current) return;
      if (mode === "background" && pollInFlightRef.current) return;
      const isForeground = mode !== "background";
      const seq = isForeground
        ? ++requestSeqRef.current
        : requestSeqRef.current;
      if (isForeground) {
        setDevicesLoading(true);
        if (mode === "initial" && devicesRef.current !== undefined) {
          setDevicesLoadError(undefined);
        }
      }
      pollInFlightRef.current = true;
      try {
        const next = await fetchDevices(config, identity);
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        onDevicesChange(next);
        setDevicesLoadError(undefined);
        if (
          initializedKnownRef.current &&
          bindingRef.current !== undefined &&
          next.some(
            (d) => !d.revoked && !knownDeviceIdsRef.current.has(d.device_id),
          )
        ) {
          setBinding(undefined);
        }
      } catch (cause) {
        if (
          mountedRef.current &&
          requestSeqRef.current === seq &&
          isForeground
        ) {
          setDevicesLoadError(describeApiError(cause));
        }
      } finally {
        if (requestSeqRef.current === seq) {
          pollInFlightRef.current = false;
          if (mountedRef.current && isForeground) {
            setDevicesLoading(false);
          }
        }
      }
    },
    [config, identity, onDevicesChange],
  );

  useEffect(() => {
    const mode = devicesRef.current === undefined ? "initial" : "background";
    void loadDevices(mode);
    const intervalMs = binding !== undefined ? 2000 : 5000;
    const interval = setInterval(
      () => void loadDevices("background"),
      intervalMs,
    );
    return () => {
      clearInterval(interval);
    };
  }, [binding, loadDevices]);

  async function generateBindingCode() {
    setBindingBusy(true);
    setDeviceActionError(undefined);
    resetBindingCopied();
    try {
      setBinding(await createDeviceBinding(config, identity));
    } catch (cause) {
      setDeviceActionError(describeApiError(cause));
    } finally {
      setBindingBusy(false);
    }
  }

  async function copyBindingCode() {
    if (binding === undefined) return;
    setDeviceActionError(undefined);
    const copied = await copyBindingText(binding.binding_code);
    if (!copied) {
      setDeviceActionError("无法自动复制，请点按绑定码后手动复制。");
    }
  }

  function askRevoke(device: DeviceRecord) {
    if (device.revoked) return;
    setPendingRevoke(device);
  }

  async function confirmRevoke() {
    const device = pendingRevoke;
    if (device === undefined) return;
    setPendingRevoke(undefined);
    setRevokingDevice(device.device_id);
    setDeviceActionError(undefined);
    try {
      await revokeDevice(config, identity, device.device_id);
      onDevicesChange(await fetchDevices(config, identity));
    } catch (cause) {
      setDeviceActionError(describeApiError(cause));
    } finally {
      setRevokingDevice(undefined);
    }
  }

  return (
    <>
      <section className="settings-section" aria-labelledby="device-settings">
        <div className="settings-section-heading">
          <span className="settings-section-icon" aria-hidden="true">
            <DevicesIcon size={18} />
          </span>
          <div>
            <h3 id="device-settings">设备</h3>
            <p>配对新的电脑，或撤销不再使用的设备。</p>
          </div>
        </div>
        <div className="settings-toggle">
          <span>绑定新设备</span>
          <button
            type="button"
            className="secondary"
            disabled={bindingBusy}
            onClick={() => void generateBindingCode()}
          >
            {bindingBusy ? "生成中…" : "生成绑定码"}
          </button>
        </div>
        {binding !== undefined && (
          <div className="binding-code">
            <input
              className="mono"
              value={binding.binding_code}
              readOnly
              aria-label="一次性绑定码"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className="secondary"
              onClick={() => void copyBindingCode()}
            >
              {bindingCopied ? "已复制" : "复制"}
            </button>
            <p className="settings-hint">
              10 分钟内有效，仅显示在本次设置窗口。
            </p>
          </div>
        )}
        {devices === undefined && devicesLoadError !== undefined && (
          <SectionErrorBanner
            message={devicesLoadError}
            onRetry={() => void loadDevices("retry")}
            retrying={devicesLoading}
          />
        )}
        {devices === undefined &&
          devicesLoadError === undefined &&
          devicesLoading && (
            <p className="settings-hint">正在读取已绑定设备…</p>
          )}
        {devices !== undefined && devices.length === 0 && (
          <p className="settings-hint">
            暂无已绑定设备。请点击上方按钮生成绑定码，并在客户端中完成配对。
          </p>
        )}
        {devices !== undefined && devices.length > 0 && (
          <div className="device-management">
            <span className="settings-subheading">已绑定设备</span>
            {devices.map((device) => (
              <div className="device-management-row" key={device.device_id}>
                <span className="device-management-copy">
                  <span
                    className="device-dot"
                    data-online={device.online && !device.revoked}
                  />
                  <span>
                    <span
                      className="mono"
                      title={`设备 ID: ${device.device_id}`}
                      style={{ fontWeight: 500 }}
                    >
                      {deviceFriendlyName(device)}
                    </span>
                    <small>
                      {device.revoked
                        ? "已撤销"
                        : device.online
                          ? "在线"
                          : "离线"}
                    </small>
                  </span>
                </span>
                <button
                  type="button"
                  className="secondary danger-button"
                  disabled={
                    device.revoked || revokingDevice === device.device_id
                  }
                  onClick={() => askRevoke(device)}
                >
                  {device.revoked
                    ? "已撤销"
                    : revokingDevice === device.device_id
                      ? "撤销中…"
                      : "撤销"}
                </button>
              </div>
            ))}
          </div>
        )}
        {deviceActionError !== undefined && (
          <p className="error-text" role="alert">
            {deviceActionError}
          </p>
        )}
      </section>
      <Confirm
        open={pendingRevoke !== undefined}
        title={
          pendingRevoke === undefined
            ? "撤销这台设备？"
            : `撤销 "${deviceFriendlyName(pendingRevoke)}"？`
        }
        description={
          "现有历史数据将完整保留。撤销后随时可在设备端使用新配对码重新绑定连接。"
        }
        confirmLabel="撤销设备"
        cancelLabel="保留"
        onConfirm={() => void confirmRevoke()}
        onCancel={() => setPendingRevoke(undefined)}
      />
    </>
  );
}
