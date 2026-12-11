[Setup]
AppName=Pearl
AppVersion=1.0.0
AppPublisher=Pearl
DefaultDirName={localappdata}\Programs\Pearl
DefaultGroupName=Pearl
PrivilegesRequired=lowest
SetupIconFile=Pearl.Core\pearl.ico
UninstallDisplayIcon={app}\Pearl.exe
OutputDir=release
OutputBaseFilename=PearlSetup
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
; Bundles Pearl.exe and all companion folders (libvlc, etc.) from Pearl.Core\singlefile
Source: "Pearl.Core\singlefile\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Pearl"; Filename: "{app}\Pearl.exe"
Name: "{autodesktop}\Pearl"; Filename: "{app}\Pearl.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Pearl.exe"; Description: "{cm:LaunchProgram,Pearl}"; Flags: nowait postinstall skipifsilent