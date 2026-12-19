; Register Vespera as a Windows browser candidate (Default Apps).
; Windows still asks the user to confirm; never fake UserChoice.
!macro customInstall
  WriteRegStr HKCU "Software\Classes\VesperaURL" "" "Vespera URL"
  WriteRegStr HKCU "Software\Classes\VesperaURL" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\VesperaURL\shell\open\command" "" '"$INSTDIR\Vespera.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\VesperaURL\DefaultIcon" "" '"$INSTDIR\Vespera.exe",0'
  WriteRegStr HKCU "Software\Classes\VesperaHTML" "" "Vespera HTML Document"
  WriteRegStr HKCU "Software\Classes\VesperaHTML\shell\open\command" "" '"$INSTDIR\Vespera.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\VesperaHTML\DefaultIcon" "" '"$INSTDIR\Vespera.exe",0'
  WriteRegStr HKCU "Software\Vespera\Capabilities" "ApplicationName" "Vespera"
  WriteRegStr HKCU "Software\Vespera\Capabilities" "ApplicationDescription" "Vespera Browser"
  WriteRegStr HKCU "Software\Vespera\Capabilities" "ApplicationIcon" '"$INSTDIR\Vespera.exe",0'
  WriteRegStr HKCU "Software\Vespera\Capabilities\URLAssociations" "http" "VesperaURL"
  WriteRegStr HKCU "Software\Vespera\Capabilities\URLAssociations" "https" "VesperaURL"
  WriteRegStr HKCU "Software\Vespera\Capabilities\FileAssociations" ".htm" "VesperaHTML"
  WriteRegStr HKCU "Software\Vespera\Capabilities\FileAssociations" ".html" "VesperaHTML"
  WriteRegStr HKCU "Software\Vespera\Capabilities\FileAssociations" ".shtml" "VesperaHTML"
  WriteRegStr HKCU "Software\RegisteredApplications" "Vespera" "Software\Vespera\Capabilities"
!macroend
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\VesperaURL"
  DeleteRegKey HKCU "Software\Classes\VesperaHTML"
  DeleteRegKey HKCU "Software\Vespera\Capabilities"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Vespera"
!macroend
