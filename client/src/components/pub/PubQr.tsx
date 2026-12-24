import { QRCodeSVG } from 'qrcode.react';

/** The QR code that opens the join form with the room code filled in. */
export function PubQr({ code }: { code: string }) {
  return (
    <div className="tc-qr">
      <QRCodeSVG
        value={`${window.location.origin}/?code=${encodeURIComponent(code)}`}
        size={160}
        marginSize={1}
        title={`Scan to join room ${code}`}
      />
    </div>
  );
}
