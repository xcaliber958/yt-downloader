Set fso = CreateObject("Scripting.FileSystemObject")
bridgeDir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = bridgeDir
sh.Run "pythonw.exe """ & bridgeDir & "\bridge.py""", 0, False
