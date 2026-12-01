///|
fn manifest_edit(start : Int32, end : Int32, text : String) -> Json {
  { "start": start, "end": end, "text": text }
}

///|
fn manifest_error(message : String) -> String {
  let result : Json = { "error": message }
  result.stringify()
}

///|
fn insert_manifest_field(loc : @basic.Location, text : String) -> Json {
  let offset = loc.start.cnum + 1
  manifest_edit(offset, offset, "\n\{text},\n")
}

///|
fn manifest_target_fields(target : String, exports_json : String) -> String {
  if target == "js" {
    "{ \"format\": \"esm\", \"exports\": \{exports_json} }"
  } else {
    "{ \"exports\": \{exports_json} }"
  }
}

///|
pub fn plan_moon_pkg_exports(
  source : String,
  names : FixedArray[String],
  targets : FixedArray[String],
) -> String {
  let result = @moon_config.parse_moon_pkg(source, validate=false)
  if result.diagnostics.errors.get(0) is Some(error) {
    return manifest_error(
      "Invalid moon.pkg at line \{error.loc.start.lnum}: \{error.msg}",
    )
  }
  let exports_json = Json::array(names.iter().map(Json::string).collect()).stringify()
  let edits : Array[Json] = []
  match @moon_config.find_field_in_options(result.ast, "link") {
    None => {
      let target_fields = targets
        .iter()
        .map(target => {
          "\"\{target}\": \{manifest_target_fields(target, exports_json)}"
        })
        .collect()
        .join(", ")
      let field = "  link: { \{target_fields} }"
      let options = @moon_config.find_statements(result.ast, "options")
      match options.0.get(0) {
        Some(Expr(Apply(args_loc~, ..))) =>
          edits.push(insert_manifest_field(args_loc, field))
        _ => edits.push(manifest_edit(-1, -1, "\noptions(\n\{field},\n)\n"))
      }
    }
    Some(Map(fields~, loc~)) =>
      for target in targets {
        match @moon_config.find_field(fields, target) {
          None => {
            let field = "\"\{target}\": \{manifest_target_fields(target, exports_json)}"
            edits.push(insert_manifest_field(loc, field))
          }
          Some(Map(fields~, loc~)) =>
            match @moon_config.find_field(fields, "exports") {
              Some(value) => {
                let loc = value.loc()
                edits.push(
                  manifest_edit(loc.start.cnum, loc.end.cnum, exports_json),
                )
              }
              None =>
                edits.push(
                  insert_manifest_field(loc, "\"exports\": \{exports_json}"),
                )
            }
          Some(_) =>
            return manifest_error(
              "Expected an object for link.\{target} in moon.pkg",
            )
        }
      }
    Some(_) => return manifest_error("Expected an object for link in moon.pkg")
  }
  let response : Json = { "edits": Json::array(edits) }
  response.stringify()
}
