use crate::error::{JobError, JobResult};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use uuid::Uuid;

/// Opens a value sealed by the web app: 12-byte nonce, ciphertext, 16-byte tag.
/// The connection id is authenticated, so a token copied to another row does not open.
pub fn open(key: &[u8; 32], connection: Uuid, sealed: &[u8]) -> JobResult<String> {
    let failed = || JobError::permanent("credential_unreadable", "The stored Google access could not be opened. Connect again.");
    let (nonce, body) = sealed.split_at_checked(12).ok_or_else(failed)?;
    let context = connection.to_string();
    let nonce: [u8; 12] = nonce.try_into().map_err(|_| failed())?;
    let plain = Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(&nonce), Payload { msg: body, aad: context.as_bytes() })
        .map_err(|_| failed())?;
    String::from_utf8(plain).map_err(|_| failed())
}
