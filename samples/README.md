# KGM 测试样本

`test-sample.kgm` 来自 `ghtz08/kugou-kgm-decoder` 的官方测试目录。原文件名为 `assets/test_kugou_kgm.dat`，这里只把扩展名改为 `.kgm`，文件内容没有修改。

- 来源：https://github.com/ghtz08/kugou-kgm-decoder/tree/20ee463537e241de443166aec326b99f3bd8f534/assets
- 原始文件：https://raw.githubusercontent.com/ghtz08/kugou-kgm-decoder/20ee463537e241de443166aec326b99f3bd8f534/assets/test_kugou_kgm.dat
- 文件大小：5,387 字节
- SHA256：`a1b8e56ce0fa56aabb917cece4d66ffcd5ffddb3028f5b686f30d679d7ac4dab`
- 许可证：Anti-996 v1.0，见 `../third_party/kugou-kgm-decoder/LICENSE`

上游 Rust 测试会把此样本与 `test_kugou_kgm_right.dat` 的解码结果逐字节比较。该参考文件为 4,363 字节，以 ID3 标签开头。当前项目只下载并校验了样本及其 Git blob 身份，尚未在本机运行 Windows 解码器。

这是一个很短的解码测试夹具，不是完整歌曲。安装 KGM 解码器后，可通过播放器的“导入音乐”选择它，验证 KGM 导入链路；请另用正常长度的授权歌曲测试平滑淡入、自适应多段淡出和定时播放。
