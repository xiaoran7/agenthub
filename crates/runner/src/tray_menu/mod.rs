pub mod types;
pub use types::*;

pub mod detail_inspect;

pub mod builder;
pub use builder::*;

#[cfg(any(target_os = "windows", test))]
#[allow(unused_imports)]
pub(crate) mod theme;
#[cfg(any(target_os = "windows", test))]
#[allow(unused_imports)]
pub(crate) use theme::*;

#[cfg(any(target_os = "windows", test))]
#[allow(unused_imports)]
pub(crate) mod layout;
#[cfg(any(target_os = "windows", test))]
#[allow(unused_imports)]
pub(crate) use layout::*;

#[cfg(any(target_os = "windows", test))]
#[allow(unused_imports)]
pub(crate) mod nav;
#[cfg(any(target_os = "windows", test))]
#[allow(unused_imports)]
pub(crate) use nav::*;

#[cfg(target_os = "windows")]
#[allow(unused_imports)]
pub(crate) mod raster;
#[cfg(target_os = "windows")]
#[allow(unused_imports)]
pub(crate) use raster::*;

#[cfg(target_os = "windows")]
#[allow(unused_imports)]
pub(crate) mod icons;
#[cfg(target_os = "windows")]
#[allow(unused_imports)]
pub(crate) use icons::*;

#[cfg(target_os = "windows")]
pub mod win32;
#[cfg(target_os = "windows")]
pub use win32::{closed_within, hide, hide_if_clicked_away, is_visible, show, shown_within};

#[cfg(test)]
mod tests;
