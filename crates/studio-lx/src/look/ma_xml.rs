use serde_json::Value;
use super::import::Imported;
pub fn detect_ma(_name: &str, _buf: &[u8]) -> Option<String> { None }
pub fn read_ma(_buf: &[u8], _options: &Value, _current: &Value, _format: &str) -> Result<Imported, String> { Err("grandMA import is not built yet".into()) }
