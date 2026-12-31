; User-visible progress details for the standard Tauri NSIS wizard.
; The installer page exposes these DetailPrint messages under its Details control.
!macro NSIS_HOOK_PREINSTALL
  DetailPrint "Preparing the Vespera installation..."
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Vespera has been installed to: $INSTDIR"
  ; Silent in-app update (update.rs sets VESPERA_SILENT_UPDATE=1 and /S):
  ; relaunch Vespera so the update feels like a restart, not a disappearance.
  ReadEnvStr $0 VESPERA_SILENT_UPDATE
  StrCmp $0 "1" 0 +2
    Exec '"$INSTDIR\Vespera.exe"'
  DetailPrint "On the Finish page, choose whether to run Vespera or create a desktop shortcut."
; Taskbar identity:  DetailPrint "Setting Vespera taskbar identity (app.vespera.browser)..."
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "$$code = ''using System; using System.Runtime.InteropServices; public static class LnkAumi { [DllImport(\"shell32.dll\", CharSet=CharSet.Unicode)] static extern int SHGetPropertyStoreFromParsingName(string p, IntPtr b, int f, ref Guid g, out IntPtr s); [StructLayout(LayoutKind.Sequential, Pack=4)] struct Key { public Guid fmtid; public uint pid; } [StructLayout(LayoutKind.Explicit)] struct Variant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr ptr; } [DllImport(\"ole32.dll\")] static extern int PropVariantClear(ref Variant v); public static void Set(string path, string aumi) { var iid = new Guid(\"886d8eeb-8cf2-4446-8d02-cdba1dbdcf99\"); IntPtr store; if (SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, 2, ref iid, out store) != 0) return; var key = new Key { fmtid = new Guid(\"9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3\"), pid = 5 }; var val = new Variant { vt = 31, ptr = Marshal.StringToCoTaskMemUni(aumi) }; var set = (Func<IntPtr, Key, Variant, int>)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(store), 6 * IntPtr.Size), typeof(Func<IntPtr, Key, Variant, int>)); set(store, key, val); var commit = (Func<IntPtr, int>)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(store), 7 * IntPtr.Size), typeof(Func<IntPtr, int>)); commit(store); PropVariantClear(ref val); Marshal.Release(store); } }''; Add-Type -TypeDefinition $$code; @(\"$$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Vespera\Vespera.lnk\", \"$$env:USERPROFILE\Desktop\Vespera.lnk\", \"$$env:PUBLIC\Desktop\Vespera.lnk\") | ForEach-Object { if (Test-Path $$_) { [LnkAumi]::Set($$_, \"app.vespera.browser\") } }"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Removing Vespera from this device..."
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DetailPrint "Vespera has been removed."
!macroend
