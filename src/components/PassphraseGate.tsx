import { useEffect, useRef, useState } from 'react';
import { LockKeyhole } from 'lucide-react';

interface PassphraseGateProps {
  open: boolean;
  error: string;
  onSubmit: (passphrase: string) => void;
}

export function PassphraseGate({ open, error, onSubmit }: PassphraseGateProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [passphrase, setPassphrase] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) {
      dialog.close();
      setPassphrase('');
    }
  }, [open]);

  return (
    <dialog ref={dialogRef} className="passphrase-dialog" aria-labelledby="passphrase-title" onCancel={(event) => event.preventDefault()}>
      <form className="passphrase-form" onSubmit={(event) => { event.preventDefault(); onSubmit(passphrase); }}>
        <LockKeyhole size={28} />
        <div>
          <span className="eyebrow">FAMILY ACCESS</span>
          <h2 id="passphrase-title">请输入家庭访问口令</h2>
          <p>这个公开站点启用了接口口令。请向部署者获取，不要使用百炼 API Key。</p>
        </div>
        <label>
          <span>访问口令</span>
          <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} minLength={12} maxLength={256} autoComplete="current-password" autoFocus required />
        </label>
        {error && <p className="passphrase-error" role="alert">{error}</p>}
        <button type="submit">保存并进入</button>
        <small>口令只保存在当前浏览器，用于减少陌生人随手调用；能访问此设备或页面的人仍可能读取它，这不是强认证。</small>
      </form>
    </dialog>
  );
}
