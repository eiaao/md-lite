; Text, data, logs and code (fileTypes.js) list MD Lite under "Open with". Their default app stays
; what it was; only Markdown is claimed, by fileAssociations in tauri.conf.json.
!define OPEN_WITH_PROGID "MDLiteCN.File"

!macro EACH_OPEN_WITH ACTION
  !insertmacro ${ACTION} "txt"
  !insertmacro ${ACTION} "text"
  !insertmacro ${ACTION} "csv"
  !insertmacro ${ACTION} "tsv"
  !insertmacro ${ACTION} "log"
  !insertmacro ${ACTION} "sql"
  !insertmacro ${ACTION} "psql"
  !insertmacro ${ACTION} "sh"
  !insertmacro ${ACTION} "bash"
  !insertmacro ${ACTION} "zsh"
  !insertmacro ${ACTION} "fish"
  !insertmacro ${ACTION} "command"
  !insertmacro ${ACTION} "json"
  !insertmacro ${ACTION} "jsonc"
  !insertmacro ${ACTION} "geojson"
  !insertmacro ${ACTION} "yaml"
  !insertmacro ${ACTION} "yml"
  !insertmacro ${ACTION} "toml"
  !insertmacro ${ACTION} "ini"
  !insertmacro ${ACTION} "conf"
  !insertmacro ${ACTION} "cfg"
  !insertmacro ${ACTION} "env"
  !insertmacro ${ACTION} "properties"
  !insertmacro ${ACTION} "xml"
  !insertmacro ${ACTION} "plist"
  !insertmacro ${ACTION} "svg"
  !insertmacro ${ACTION} "ipynb"
  !insertmacro ${ACTION} "py"
  !insertmacro ${ACTION} "rb"
  !insertmacro ${ACTION} "pl"
  !insertmacro ${ACTION} "r"
  !insertmacro ${ACTION} "js"
  !insertmacro ${ACTION} "mjs"
  !insertmacro ${ACTION} "cjs"
  !insertmacro ${ACTION} "jsx"
  !insertmacro ${ACTION} "ts"
  !insertmacro ${ACTION} "tsx"
  !insertmacro ${ACTION} "swift"
  !insertmacro ${ACTION} "go"
  !insertmacro ${ACTION} "rs"
  !insertmacro ${ACTION} "java"
  !insertmacro ${ACTION} "kt"
  !insertmacro ${ACTION} "kts"
  !insertmacro ${ACTION} "c"
  !insertmacro ${ACTION} "h"
  !insertmacro ${ACTION} "cpp"
  !insertmacro ${ACTION} "cc"
  !insertmacro ${ACTION} "hpp"
  !insertmacro ${ACTION} "m"
  !insertmacro ${ACTION} "cs"
  !insertmacro ${ACTION} "php"
  !insertmacro ${ACTION} "dart"
  !insertmacro ${ACTION} "scala"
  !insertmacro ${ACTION} "lua"
  !insertmacro ${ACTION} "ex"
  !insertmacro ${ACTION} "exs"
  !insertmacro ${ACTION} "css"
  !insertmacro ${ACTION} "scss"
  !insertmacro ${ACTION} "less"
  !insertmacro ${ACTION} "html"
  !insertmacro ${ACTION} "htm"
  !insertmacro ${ACTION} "vue"
  !insertmacro ${ACTION} "graphql"
  !insertmacro ${ACTION} "gql"
  !insertmacro ${ACTION} "diff"
  !insertmacro ${ACTION} "patch"
  !insertmacro ${ACTION} "ps1"
  !insertmacro ${ACTION} "nix"
  !insertmacro ${ACTION} "zig"
  !insertmacro ${ACTION} "jl"
!macroend

!macro ADD_OPEN_WITH EXT
  WriteRegNone SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${OPEN_WITH_PROGID}"
!macroend

!macro REMOVE_OPEN_WITH EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${OPEN_WITH_PROGID}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\${OPEN_WITH_PROGID}" "" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\${OPEN_WITH_PROGID}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  !insertmacro EACH_OPEN_WITH ADD_OPEN_WITH
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro EACH_OPEN_WITH REMOVE_OPEN_WITH
  DeleteRegKey SHCTX "Software\Classes\${OPEN_WITH_PROGID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
