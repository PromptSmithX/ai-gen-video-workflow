# POD Video Studio — hướng dẫn cài và dùng

Dành cho người nhận bản cài. Đọc hết một lượt trước khi bắt đầu, khoảng 3 phút.

## Bạn cần gì

- Máy Windows 10 hoặc 11.
- **Một tài khoản muse.ai của riêng bạn.** App sẽ mở cửa sổ đăng nhập; bạn tự đăng nhập ở đó. App không
  giữ mật khẩu của bạn.
- Khoảng 1,5 GB trống.

Không cần cài thêm gì khác: không cần ffmpeg, không cần Python, không cần tự cài Muse4AI. Mọi thứ nằm trong
file cài.

## 1. Kiểm tra file trước khi mở

File cài **chưa được ký số**, nên Windows sẽ cảnh báo. Trước khi bỏ qua cảnh báo đó, hãy tự kiểm file đúng là
bản được gửi cho bạn. Mở PowerShell tại thư mục chứa file và chạy:

```powershell
Get-FileHash ".\POD Video Studio Setup 0.2.5.exe" -Algorithm SHA256
```

Đối chiếu chuỗi hiện ra với chuỗi người gửi đưa cho bạn. **Khác nhau thì đừng cài, báo lại ngay.**

Bước này không phải hình thức: bấm qua cảnh báo bảo mật cũng đúng là cách phần mềm độc hại lây lan, nên cách
duy nhất để bạn an tâm là so mã băm.

## 1b. Nâng cấp từ bản cũ

Cài 0.2.5 đè lên bản đang có, **không cần gỡ**. Video, mã SKU và mọi dữ liệu cũ được giữ nguyên.

Bản 0.2.5 sửa ba thứ so với 0.2.3:

- **Không xếp hàng được video thứ hai.** Trong lúc một video đang chạy, nút **Generate video** bị mờ và màn
  hình báo *"Provider is not ready"*, nên mỗi lần chỉ làm được một video. App không hỏng: hàng đợi vẫn chạy
  đúng, chỉ là màn hình không cho bạn đặt thêm. Bản này cho upload ảnh tiếp theo và bấm **Generate video**
  ngay khi đang có video chạy — video mới vào tab **Queue** và tự chạy sau.
- **Mỗi người phải dùng tài khoản muse.ai của riêng mình.** Dùng chung một tài khoản cho nhiều máy đã làm
  muse.ai tạm khoá tài khoản đó. Bản này thêm nút **Switch Muse account** ở góc trên bên phải để bạn tự
  chuyển sang tài khoản của mình — xem mục 6. **Nếu máy bạn đang đăng nhập tài khoản dùng chung, hãy đổi
  ngay sau khi cài.**
- **Lỗi app không mở được.** Một số máy hiện bảng *"Muse4AI could not start — Error while decrypting the
  ciphertext provided to safeStorage.decryptString"* rồi tắt luôn, không vào được nữa. Lỗi này xảy ra khi
  dữ liệu Muse4AI được chép từ máy khác sang. Bản này mở được bình thường; app chỉ hỏi bạn đăng nhập Muse
  lại một lần.

Nếu bạn còn dòng nào báo *Download failed* trong tab **Queue** từ các bản cũ, vẫn bấm **Retry Download** được —
app ghép lại từ các clip đã có và **không dùng thêm lượt Muse nào**.

## 2. Cài

1. Mở file `POD Video Studio Setup 0.2.5.exe`.
2. Windows hiện **"Windows protected your PC"** → bấm **More info** → **Run anyway**.
3. Trình cài chạy, chọn được thư mục cài. Không cần quyền quản trị máy.

Nếu máy có phần mềm diệt virus chặn file, báo lại người gửi thay vì tự tắt phần mềm đó.

## 3. Lần chạy đầu

Mở **POD Video Studio**. Màn hình **Set up Muse** hiện ra với ba bước, app tự làm hai bước đầu.

1. Bấm **Sign in to Muse**.
2. Một cửa sổ Muse4AI mở ra. Đăng nhập muse.ai bằng tài khoản của bạn trong cửa sổ đó.
3. Màn hình tự đóng khi xong. Từ đó trở đi vào thẳng **Create video**, kể cả sau khi khởi động lại máy.

Nếu máy bạn đã có Muse4AI bản khác đang chạy, app sẽ hiện **Use the bundled version**. Bấm vào đó; tài khoản và
thiết lập Muse4AI cũ của bạn không bị mất.

## 4. Tạo video

1. Kéo ảnh mockup áo vào vùng upload.
2. **Mã SKU đã được điền sẵn** dạng `20261130-001` và không sửa được. Mỗi video một mã, mã tự tăng.
   **Lưu ý: mã này do app tự sinh theo ngày, không phải mã sản phẩm trên sàn.** Nếu bạn cần đối chiếu, hãy tự ghi
   lại mã nào ứng với sản phẩm nào.
3. Điền **Product name** nếu muốn.
4. Bấm **Generate video**.

Thời gian và lượt dùng:

| Loại video | Thời gian | Lượt Muse |
|---|---|---|
| Video ghép nhiều cảnh | 5–7 phút | **3 lượt** |
| Video một cảnh | 2–3 phút | 1 lượt |

Khoảng 70% video sẽ là loại ghép nhiều cảnh. Lượt tính vào quota tuần của **tài khoản muse.ai của bạn**, nên đừng
bấm tạo hàng loạt rồi bỏ đi.

App chỉ chạy **một video một lúc**. Các video khác xếp hàng trong tab **Queue**.

## 5. Video lưu ở đâu

```
Documents\POD_VIDEO_LIBRARY\<mã SKU>\videos\
```

Xem lại trong tab **Library**. Gỡ app **không** xoá thư mục này.

Dữ liệu app (cơ sở dữ liệu, log) ở `%APPDATA%\POD Video Studio\`, cũng được giữ lại khi gỡ hoặc cập nhật.

## 6. Vài điều để không bị bất ngờ

- **Giao diện tiếng Anh.** Chưa có bản tiếng Việt.
- **Không có tab Admin.** Bạn không đổi được thiết lập; muốn đổi thì cần bản cài mới từ người gửi.
- **Không xem được nội dung prompt.** App tự dựng prompt và gửi đi; phần đó là tài sản của công ty.
- Nếu nút **Generate video** bị mờ, nhìn dòng chữ ngay trên nút: app đang báo lý do, thường là chưa upload ảnh
  hoặc chưa đăng nhập Muse.
- **Có thể xếp hàng video mới ngay khi đang tạo video.** Trong lúc một video đang chạy, bạn vẫn có thể upload
  ảnh tiếp theo và bấm **Generate video** — video mới sẽ tự vào hàng đợi ở tab **Queue** và chạy sau khi
  video trước xong.
- Nếu hiện *"This video cannot be generated with the current settings. Please contact an administrator."* thì không
  phải lỗi của bạn — báo lại người gửi.
- **Đổi tài khoản muse.ai:** nút **Switch Muse account** ở góc trên bên phải dùng để chuyển sang tài khoản
  muse.ai khác. Khi bấm xác nhận, app sẽ đăng xuất tài khoản hiện tại và mở lại màn hình **Set up Muse** để
  bạn đăng nhập bằng tài khoản của mình. **Mọi video đang tạo dở vào lúc đó sẽ bị dừng**, nên hãy đợi
  video xong rồi hãy đổi tài khoản.

Nếu trước đây máy bạn từng hiện lỗi *"Muse4AI could not start / safeStorage.decryptString"*, bản cài mới đã
sửa lỗi đó — bạn chỉ cần cài đè lên, app sẽ tự mở lại bước đăng nhập để bạn đăng nhập Muse một lần nữa.

## 7. Khi có lỗi

Gửi lại cho người phụ trách:

1. Toàn bộ thư mục `%APPDATA%\POD Video Studio\logs\` (gõ đúng chuỗi đó vào thanh địa chỉ File Explorer).
2. Mã SKU của video bị lỗi.
3. Thông báo lỗi bạn thấy trên màn hình.

Log **không** chứa mật khẩu, khoá API hay nội dung prompt, nên gửi đi là an toàn.
