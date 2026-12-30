# WD0021 free 24/7 hosting (no PC needed)

Recommended free host: **Oracle Cloud Always Free** Ubuntu VM (AMD micro or Ampere ARM).

## 1. Create the free VM

1. Sign up at cloud.oracle.com (Always Free).
2. Create a Compute instance:
   - Image: Ubuntu 22.04 or 24.04
   - Shape: `VM.Standard.E2.1.Micro` (Always Free) or an `A1` ARM shape
   - Add your public SSH key
3. Note the VM's public IP.

## 2. Upload the app and install

Easiest: from PowerShell in the project folder run the uploader:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\upload.ps1 -ServerIp <VM_IP>
```

Or manually from Git Bash:

```bash
scp -r package.json package-lock.json server.js src public sounds tools deploy ubuntu@<VM_IP>:~/
```

SSH into the VM:

```bash
ssh ubuntu@<VM_IP>
cd ~
sudo bash deploy/install.sh
```

`install.sh` installs Node 22, copies WD0021 to `/opt/wd0021`, installs dependencies and starts a systemd service that restarts itself automatically. The service also gets a fresh restart every **5 minutes** (`RuntimeMaxSec=300`) so stuck voice connections recover. Your current owner/settings are seeded from `deploy/settings.seed.json` on first install.

Useful commands:

```bash
sudo systemctl status wd0021
sudo systemctl restart wd0021
tail -f /opt/wd0021/server.log
```

## 3. Reach the panel safely (free)

The panel binds to `127.0.0.1:8021` (private to the VM). Connect your PC and your friend's PC with **Tailscale** (free):

On the VM:

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg 8021
```

Install Tailscale on your PC and your friend's PC, log in to the same tailnet, then open the `https://<vm-name>.<tailnet>.ts.net` address shown by `tailscale serve` (or `tailscale status`).

Do NOT open port 8021 to the whole internet without a password/tunnel: anyone with the link could control your accounts.

## 4. Where the data lives

On the VM: `/opt/wd0021/data` (accounts, settings, tokens).
Back it up from time to time:

```bash
tar -czf wd0021-data.tar.gz -C /opt/wd0021 data
```

To move to a new VM later, copy `data/` to the new `/opt/wd0021/data` before starting.
