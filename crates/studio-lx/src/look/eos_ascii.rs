use serde_json::Value;
use super::import::Imported;
pub fn read_eos(_buf: &[u8], _options: &Value, _current: &Value) -> Result<Imported, String> { Err("Eos ASCII import is not built yet".into()) }
