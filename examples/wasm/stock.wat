;; Arithmetic for a small warehouse. All quantities are signed 32-bit integers.
(module
  (func (export "available") (param $stock i32) (param $reserved i32) (result i32)
    (i32.sub (local.get $stock) (local.get $reserved)))
  (func (export "received") (param $stock i32) (param $delivery i32) (result i32)
    (i32.add (local.get $stock) (local.get $delivery)))
  (func (export "full_boxes") (param $items i32) (param $per_box i32) (result i32)
    (i32.div_s (local.get $items) (local.get $per_box)))
  (func (export "dozens_to_items") (param $dozens i32) (result i32)
    (i32.mul (local.get $dozens) (i32.const 12)))
)
