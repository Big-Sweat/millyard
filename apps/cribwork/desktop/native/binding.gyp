{
  # Exceptions and the optimiser are set again in every target below: on Mac and Windows node-gyp's own defaults are applied after
  # target_defaults and would switch them off.
  "variables": { "pic%": "-fPIC" },
  "target_defaults": {
    "include_dirs": ["<!@(node -p \"[process.env.CRIBWORK_NAPI_HEADERS].filter(Boolean).join(' ')\")"],
    "defines": ["NAPI_VERSION=8", "NOMINMAX", "WIN32_LEAN_AND_MEAN"],
    "cflags!": ["-fno-exceptions"], "cflags_cc!": ["-fno-exceptions", "-fno-rtti", "-std=gnu++20", "-std=gnu++17"],
    "cflags_cc": ["-std=c++17", "-O3", "-fexceptions", "-frtti", "-fvisibility=hidden", "-Wno-unknown-pragmas"],
    "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "GCC_OPTIMIZATION_LEVEL": "3", "MACOSX_DEPLOYMENT_TARGET": "11.0", "GCC_SYMBOLS_PRIVATE_EXTERN": "YES" },
    "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1, "Optimization": 2, "AdditionalOptions": ["/std:c++17", "/Zc:__cplusplus", "/bigobj"] } },
    "msvs_disabled_warnings": [4244, 4267, 4305, 4068, 4101, 4189, 4456, 4457, 4458, 4459, 4127, 4701, 4703, 4018, 4146]
  },
  "targets": [
    {
      "target_name": "kern_avx2", "type": "static_library",
      "sources": ["src/kern_avx2.cpp"],
      "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0" }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1 } },
      "conditions": [["target_arch=='x64'", { "cflags_cc": ["-mavx2", "-mfma"], "xcode_settings": { "OTHER_CFLAGS": ["-mavx2", "-mfma"] }, "msvs_settings": { "VCCLCompilerTool": { "EnableEnhancedInstructionSet": 5 } } }]]
    },
    {
      "target_name": "kern_avx512", "type": "static_library",
      "sources": ["src/kern_avx512.cpp"],
      "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0" }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1 } },
      "conditions": [["target_arch=='x64'", { "cflags_cc": ["-mavx2", "-mfma", "-mavx512f", "-mavx512dq", "-mavx512vl"], "xcode_settings": { "OTHER_CFLAGS": ["-mavx2", "-mfma", "-mavx512f", "-mavx512dq", "-mavx512vl"] }, "msvs_settings": { "VCCLCompilerTool": { "AdditionalOptions": ["/arch:AVX512"] } } }]]
    },
    {
      "target_name": "mg_avx2", "type": "static_library",
      "sources": ["src/mg_avx2.cpp"],
      "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0" }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1 } },
      "conditions": [["target_arch=='x64'", { "cflags_cc": ["-mavx2", "-mfma"], "xcode_settings": { "OTHER_CFLAGS": ["-mavx2", "-mfma"] }, "msvs_settings": { "VCCLCompilerTool": { "EnableEnhancedInstructionSet": 5 } } }]]
    },
    {
      "target_name": "quick", "type": "static_library",
      "sources": ["src/quick.cpp"],
      "cflags_cc": ["-ffast-math"], "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0", "OTHER_CFLAGS": ["-ffast-math"] }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1, "FloatingPointModel": 2 } }
    },
    {
      "target_name": "quick_avx2", "type": "static_library",
      "sources": ["src/quick_avx2.cpp"],
      "cflags_cc": ["-ffast-math"], "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0", "OTHER_CFLAGS": ["-ffast-math"] }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1, "FloatingPointModel": 2 } },
      "conditions": [["target_arch=='x64'", { "cflags_cc": ["-mavx2", "-mfma"], "xcode_settings": { "OTHER_CFLAGS": ["-mavx2", "-mfma"] }, "msvs_settings": { "VCCLCompilerTool": { "EnableEnhancedInstructionSet": 5 } } }]]
    },
    {
      "target_name": "elem_avx2", "type": "static_library",
      "sources": ["src/elem_avx2.cpp"],
      "cflags_cc": ["-ffp-contract=off"], "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0", "OTHER_CFLAGS": ["-ffp-contract=off"] }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1 } },
      "conditions": [["target_arch=='x64'", { "cflags_cc": ["-mavx2"], "xcode_settings": { "OTHER_CFLAGS": ["-mavx2"] }, "msvs_settings": { "VCCLCompilerTool": { "EnableEnhancedInstructionSet": 5 } } }]]
    },
    {
      "target_name": "cribwork",
      "sources": ["src/addon.cpp", "src/pool.cpp", "src/ldl.cpp", "src/iter.cpp", "src/kern_base.cpp", "src/explicit.cpp",
        "src/mg.cpp", "src/mg_bind.cpp", "src/order.cpp", "src/elem.cpp"],
      "dependencies": ["kern_avx2", "kern_avx512", "quick", "quick_avx2", "mg_avx2", "elem_avx2"],
      "cflags_cc": ["-ffp-contract=off"], "xcode_settings": { "GCC_ENABLE_CPP_EXCEPTIONS": "YES", "GCC_OPTIMIZATION_LEVEL": "3", "CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0", "OTHER_CFLAGS": ["-ffp-contract=off"] }, "msvs_settings": { "VCCLCompilerTool": { "ExceptionHandling": 1 } },
      "conditions": [["OS=='linux'", { "libraries": ["-lpthread"], "ldflags": ["-Wl,--exclude-libs,ALL"] }]]
    }
  ]
}
