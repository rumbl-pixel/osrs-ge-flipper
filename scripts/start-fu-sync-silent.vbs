Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\.."
WshShell.Run """C:\Program Files\nodejs\node.exe"" scripts\watch-flipping-utilities.mjs", 0, False
