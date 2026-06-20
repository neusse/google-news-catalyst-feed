$ErrorActionPreference = "Stop"

$AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$Server = Join-Path $AppRoot "server.py"

python $Server --host 127.0.0.1 --port 8765
