param(
  [Parameter(Mandatory = $true)][int]$AppProcessId,
  [Parameter(Mandatory = $true)][long]$WindowHandle,
  [Parameter(Mandatory = $true)][string]$FixturePath
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ResumePickerNative {
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr hwnd, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
}
'@
$window = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$WindowHandle)
if ($window.Current.ProcessId -ne $AppProcessId) { throw 'Window does not belong to the test process.' }
$fixture = (Resolve-Path -LiteralPath $FixturePath).Path
function Find-NamedElement([string]$name) {
  $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)
  return $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
function Get-Picker {
  $conditions = [System.Windows.Automation.Condition[]]@(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppProcessId)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770'))
  )
  $condition = New-Object System.Windows.Automation.AndCondition -ArgumentList (,$conditions)
  return [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
}
$picker = Get-Picker
if (-not $picker) {
  $button = Find-NamedElement 'Attach resume'
  if (-not $button) { $button = Find-NamedElement 'Replace resume' }
  if (-not $button) { throw 'Resume upload control is absent.' }
  $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  $deadline = [DateTime]::UtcNow.AddSeconds(5)
  do { $picker = Get-Picker; if ($picker) { break }; Start-Sleep -Milliseconds 100 } while ([DateTime]::UtcNow -lt $deadline)
}
if (-not $picker) { throw 'Native resume picker did not open.' }
$dialog = [IntPtr]$picker.Current.NativeWindowHandle
$combo = [ResumePickerNative]::GetDlgItem($dialog, 1148)
$inner = [ResumePickerNative]::FindWindowEx($combo, [IntPtr]::Zero, 'ComboBox', $null)
$edit = [ResumePickerNative]::FindWindowEx($inner, [IntPtr]::Zero, 'Edit', $null)
if ($edit -eq [IntPtr]::Zero) { throw 'Native filename input is absent.' }
$result = [UIntPtr]::Zero
$sent = [ResumePickerNative]::SendMessageTimeout($edit, 0x000C, [IntPtr]::Zero, $fixture, 2, 3000, [ref]$result)
if ($sent -eq [IntPtr]::Zero -or $result -eq [UIntPtr]::Zero) { throw 'Could not set the synthetic filename.' }
$openButton = [ResumePickerNative]::GetDlgItem($dialog, 1)
if (-not [ResumePickerNative]::PostMessage($openButton, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Could not submit the native picker.' }
$deadline = [DateTime]::UtcNow.AddSeconds(8)
do {
  $replace = Find-NamedElement 'Replace resume'
  $filename = Find-NamedElement ([IO.Path]::GetFileName($fixture))
  $remove = Find-NamedElement 'Remove resume from future requests'
  if ($replace -and $filename -and $remove -and -not (Get-Picker)) {
    [pscustomobject]@{success=$true;pid=$AppProcessId;filename=[IO.Path]::GetFileName($fixture);nativePicker=$true} | ConvertTo-Json -Compress
    exit 0
  }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
$buttons = @($window.FindAll([System.Windows.Automation.TreeScope]::Descendants,(New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))) | ForEach-Object {$_.Current.Name})
throw ('Selected synthetic file but no attached state appeared. Buttons: ' + ($buttons -join ', '))
