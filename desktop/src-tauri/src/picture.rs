//! Pictures the web view cannot show, such as TIFF and HEIC, turned into PNG by the codecs Windows has.

use crate::error::{AppError, AppResult};
use std::path::Path;

#[cfg(windows)]
pub fn as_png(path: &Path) -> AppResult<Vec<u8>> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::GENERIC_READ;
    use windows::Win32::Graphics::Imaging::*;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};

    let convert = || -> windows::core::Result<Vec<u8>> {
        // SAFETY: COM calls on objects that live in this function; `read` writes within `bytes`.
        unsafe {
            // This thread belongs to the pool and may have been here before.
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let decoder = factory.CreateDecoderFromFilename(&HSTRING::from(path), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
            let picture = WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGRA, &decoder.GetFrame(0)?)?;
            let stream = CreateStreamOnHGlobal(Default::default(), true)?;
            let encoder = factory.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let mut frame = None;
            encoder.CreateNewFrame(&mut frame, std::ptr::null_mut())?;
            let frame = frame.expect("a new frame");
            frame.Initialize(None)?;
            frame.WriteSource(&picture, std::ptr::null())?;
            frame.Commit()?;
            encoder.Commit()?;
            let mut stat = STATSTG::default();
            stream.Stat(&mut stat, STATFLAG_NONAME)?;
            let mut bytes = vec![0; stat.cbSize as usize];
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            stream.Read(bytes.as_mut_ptr().cast(), bytes.len() as u32, None).ok()?;
            Ok(bytes)
        }
    };
    convert().map_err(|e| AppError::new("io", format!("{}: {e}", path.display())))
}

#[cfg(not(windows))]
pub fn as_png(path: &Path) -> AppResult<Vec<u8>> {
    Err(AppError::new("io", format!("{}: only on Windows", path.display())))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_tiff_becomes_a_png() {
        let dir = tempfile::tempdir().unwrap();
        // Two pixels, black and white: little-endian, one 8-bit grey strip after the directory.
        let entries: [(u16, u16, u32); 9] = [(256, 3, 2), (257, 3, 1), (258, 3, 8), (259, 3, 1), (262, 3, 1), (273, 4, 122), (277, 3, 1), (278, 3, 1), (279, 4, 2)];
        let mut tiff = b"II*\0\x08\0\0\0\x09\0".to_vec();
        for (tag, kind, value) in entries {
            tiff.extend(tag.to_le_bytes().into_iter().chain(kind.to_le_bytes()).chain(1u32.to_le_bytes()).chain(value.to_le_bytes()));
        }
        tiff.extend([0, 0, 0, 0, 0, 255]);
        let path = dir.path().join("图.tif");
        std::fs::write(&path, tiff).unwrap();
        let png = as_png(&path).unwrap();
        assert!(png.starts_with(b"\x89PNG"));
        assert_eq!(png[16..24], [0, 0, 0, 2, 0, 0, 0, 1]);
        std::fs::write(&path, "not a picture").unwrap();
        assert_eq!(as_png(&path).unwrap_err().code, "io");
    }
}
