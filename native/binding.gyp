{
  "targets": [{
    "target_name": "oscshield",
    "sources": [
      "src/shared.cc",
      "src/crypto.cc",
      "src/activation.cc",
      "src/trial.cc",
      "src/binding.cc"
    ],
    "include_dirs": [
      "<!@(node -p \"require('node-addon-api').include\")"
    ],
    "dependencies": [
      "<!(node -p \"require('node-addon-api').gyp\")"
    ],
    "cflags!": ["-fno-exceptions"],
    "cflags_cc!": ["-fno-exceptions"],
    "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS"],
    "xcode_settings": {
      "GCC_ENABLE_CPP_EXCEPTIONS": "YES",
      "CLANG_CXX_LANGUAGE_STANDARD": "c++17",
      "MACOSX_DEPLOYMENT_TARGET": "11.0"
    },
    "link_settings": {
      "libraries": [
        "-L/opt/homebrew/opt/openssl@3/lib",
        "-lssl",
        "-lcrypto"
      ]
    }
  }]
}