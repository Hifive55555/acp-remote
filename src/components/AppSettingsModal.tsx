import { Laptop, Server } from "lucide-react";
import { Modal } from "./ui";

export function AppSettingsModal({
  open,
  onClose,
  theme,
  onSetTheme,
  profileCount,
  peerCount,
  onOpenServer,
  onOpenPeers,
}: {
  open: boolean;
  onClose: () => void;
  theme: "light" | "dark";
  onSetTheme: (theme: "light" | "dark") => void;
  profileCount: number;
  peerCount: number;
  onOpenServer: () => void;
  onOpenPeers: () => void;
}) {
  if (!open) return null;
  return (
    <Modal
      title="ACP Remote 设置"
      subtitle="应用的全局设置"
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="field">
        <div className="field-label">外观</div>
        <div className="segmented">
          <button
            type="button"
            className={theme === "light" ? "active" : ""}
            onClick={() => onSetTheme("light")}
          >
            浅色
          </button>
          <button
            type="button"
            className={theme === "dark" ? "active" : ""}
            onClick={() => onSetTheme("dark")}
          >
            深色
          </button>
        </div>
        <div className="field-hint">也可以在左侧栏右下角快速切换浅色 / 深色。</div>
      </div>

      <div className="settings-row">
        <div className="settings-row-info">
          <div className="field-label">
            <Server size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            服务器
          </div>
          <div className="field-hint">已保存 {profileCount} 个服务器连接</div>
        </div>
        <button type="button" className="btn sm" onClick={onOpenServer}>
          管理服务器
        </button>
      </div>

      <div className="settings-row">
        <div className="settings-row-info">
          <div className="field-label">
            <Laptop size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            附近电脑
          </div>
          <div className="field-hint">已配对 {peerCount} 台电脑</div>
        </div>
        <button type="button" className="btn sm" onClick={onOpenPeers}>
          管理附近电脑
        </button>
      </div>
    </Modal>
  );
}
