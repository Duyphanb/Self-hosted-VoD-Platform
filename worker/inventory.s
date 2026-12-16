# FFprobe 7.1 binds a decoder for every stream even with -nofind_stream_info.
# Inventory alone sees no available decoder. The independent empty codec
# allowlist still refuses every open if the loader or ABI changes.
.text
.global avcodec_find_decoder
.type avcodec_find_decoder, %function
avcodec_find_decoder:
.ifdef x86_64
    xor %eax, %eax
    ret
.else
.ifdef aarch64
    mov x0, #0
    ret
.else
.error "Unsupported inventory architecture"
.endif
.endif
