///|
fn[T] json_list(values : @list.List[T], encode : (T) -> Json) -> Json {
  Json::array(values.to_array().map(encode))
}

///|
fn[T] json_optional(value : T?, encode : (T) -> Json) -> Json {
  value.map(encode).unwrap_or(Json::null())
}

///|
fn json_location(loc : @basic.Location) -> Json {
  @json.to_json(loc)
}

///|
fn json_identifier(id : @syntax.LongIdent) -> Json {
  match id {
    Ident(name~) => { "type": "LongIdent::Ident", "0": name }
    Dot(pkg~, id~) => { "type": "LongIdent::Dot", "0": pkg, "1": id }
  }
}

///|
fn json_constructor_id(id : @syntax.ConstrId) -> Json {
  {
    "type": "ConstrId",
    "id": json_identifier(id.id),
    "loc": json_location(id.loc),
  }
}

///|
fn json_type(ty : @syntax.Type) -> Json {
  match ty {
    Any(loc~) => { "type": "Type::Any", "loc": json_location(loc) }
    Name(constr_id~, tys~, loc~) =>
      {
        "type": "Type::Name",
        "constr_id": json_constructor_id(constr_id),
        "tys": json_list(tys, json_type),
        "loc": json_location(loc),
      }
    Tuple(tys~, loc~) =>
      {
        "type": "Type::Tuple",
        "tys": json_list(tys, json_type),
        "loc": json_location(loc),
      }
    Option(ty~, loc~, question_loc~) =>
      {
        "type": "Type::Option",
        "ty": json_type(ty),
        "loc": json_location(loc),
        "question_loc": json_location(question_loc),
      }
    Arrow(args~, res~, err~, is_async~, nocancel_~, loc~) =>
      {
        "type": "Type::Arrow",
        "args": json_list(args, json_type),
        "res": json_type(res),
        "err": json_effect(err),
        "is_async": json_optional(is_async, json_location),
        "nocancel_": json_optional(nocancel_, json_location),
        "loc": json_location(loc),
      }
    Object(id) => { "type": "Type::Object", "0": json_constructor_id(id) }
  }
}

///|
fn json_effect(err : @syntax.ErrorType) -> Json {
  match err {
    ErrorType(ty~) => { "type": "ErrorType::ErrorType", "ty": json_type(ty) }
    MaybeError(ty~) => { "type": "ErrorType::MaybeError", "ty": json_type(ty) }
    DefaultErrorType(loc~) =>
      { "type": "ErrorType::DefaultErrorType", "loc": json_location(loc) }
    Noraise(loc~) => { "type": "ErrorType::Noraise", "loc": json_location(loc) }
    NoErrorType => { "type": "ErrorType::NoErrorType" }
  }
}

///|
fn json_return(result : (@syntax.Type, @syntax.ErrorType)) -> Json {
  let (ty, error) = result
  Json::array([json_type(ty), json_effect(error)])
}

///|
fn json_binder(binder : @syntax.Binder) -> Json {
  { "name": binder.name, "loc": json_location(binder.loc) }
}

///|
fn json_parameter(param : @syntax.Parameter) -> Json {
  match param {
    Positional(ty~, ..) | DiscardPositional(ty~, ..) =>
      { "$tag": "Positional", "0": json_optional(ty, json_type) }
    Labelled(binder~, ty~) =>
      {
        "$tag": "Labelled",
        "0": json_binder(binder),
        "1": json_optional(ty, json_type),
      }
    Optional(binder~, ty~, ..) =>
      {
        "$tag": "OptionalDefault",
        "0": json_binder(binder),
        "1": json_optional(ty, json_type),
      }
    QuestionOptional(binder~, ty~) =>
      {
        "$tag": "OptionalOption",
        "0": json_binder(binder),
        "1": json_optional(ty, json_type),
      }
  }
}

///|
fn json_qualified_name(name : @mbti_ast.QualifiedName) -> Json {
  { "name": json_identifier(name.name), "loc": json_location(name.loc) }
}

///|
fn json_type_parameter(param : @mbti_ast.TypeParamWithConstraints) -> Json {
  {
    "name": @json.to_json(param.name),
    "constraints": json_list(param.constraints, json_qualified_name),
  }
}

///|
fn json_simple_type_parameter(param : @mbti_ast.TypeParamNoConstraints) -> Json {
  match param {
    Name(name) => @json.to_json(name)
    Underscore(loc) => { "type": "Underscore", "loc": json_location(loc) }
  }
}

///|
fn json_visibility(vis : @syntax.Visibility) -> Json {
  match vis {
    Default => { "type": "Visibility::Default" }
    Pub(attr~, loc~) =>
      {
        "type": "Visibility::Pub",
        "attr": @json.to_json(attr),
        "loc": json_location(loc),
      }
    Priv(loc~) => { "type": "Visibility::Priv", "loc": json_location(loc) }
  }
}

///|
fn json_record_field(field : @syntax.FieldDecl) -> Json {
  let name : Json = {
    "type": "FieldName",
    "label": field.name.label,
    "loc": json_location(field.name.loc),
  }
  {
    "type": "FieldDecl",
    "name": name,
    "ty": json_type(field.ty),
    "mut": field.mut_,
    "vis": json_visibility(field.vis),
    "loc": json_location(field.loc),
  }
}

///|
fn json_constructor_param(param : @syntax.ConstrParam) -> Json {
  let label = json_optional(param.label, label => {
    "name": label.name,
    "loc": json_location(label.loc),
  })
  { "ty": json_type(param.ty), "label": label, "mut": param.mut_ }
}

///|
fn json_constructor(constructor : @syntax.ConstrDecl) -> Json {
  let name : Json = {
    "type": "ConstrName",
    "name": constructor.name.name,
    "loc": json_location(constructor.name.loc),
  }
  let args = json_optional(constructor.args, args => {
    json_list(args, json_constructor_param)
  })
  {
    "type": "ConstrDecl",
    "name": name,
    "args": args,
    "loc": json_location(constructor.loc),
  }
}

///|
fn json_type_definition(definition : @mbti_ast.TypeDefinition) -> Json {
  match definition {
    Abstract => { "type": "TypeDesc::Abstract" }
    Newtype(ty) => { "type": "TypeDesc::Newtype", "0": json_type(ty) }
    Alias(ty) => { "type": "TypeDesc::Alias", "0": json_type(ty) }
    TupleStruct(types) =>
      { "type": "TypeDesc::TupleStruct", "0": json_list(types, json_type) }
    Record(fields~) =>
      { "type": "TypeDesc::Record", "0": json_list(fields, json_record_field) }
    Variant(constructors) =>
      {
        "type": "TypeDesc::Variant",
        "0": json_list(constructors, json_constructor),
      }
    ExtensibleEnum(constructors) =>
      {
        "type": "TypeDesc::ExtensibleEnum",
        "0": json_list(constructors, json_constructor),
      }
    ExtendEnum(target~, constructors~) =>
      {
        "type": "TypeDesc::ExtendEnum",
        "target": json_qualified_name(target),
        "constructors": json_list(constructors, json_constructor),
      }
    Error(NoPayload) =>
      { "type": "TypeDesc::Error", "0": { "type": "ExceptionDecl::NoPayload" } }
    Error(EnumPayload(constructors)) =>
      {
        "type": "TypeDesc::Error",
        "0": {
          "type": "ExceptionDecl::EnumPayload",
          "0": json_list(constructors, json_constructor),
        },
      }
  }
}

///|
fn json_attrs(attrs : @list.List[@attribute.Attribute]) -> Json {
  json_list(attrs, attr => @json.to_json(attr))
}

///|
fn json_func_sig(signature : @mbti_ast.FuncSig) -> Json {
  let type_name = json_optional(signature.type_name, method => {
    let name = match method.name {
      Ident(name~) => name
      Dot(pkg~, id~) => "\{pkg}.\{id}"
    }
    { "name": name, "loc": json_location(method.loc) }
  })
  {
    "attr": json_attrs(signature.attrs),
    "type_name": type_name,
    "name": @json.to_json(signature.name),
    "params": json_list(signature.params, json_parameter),
    "return_": json_return(signature.return_),
    "type_params": json_list(signature.type_params, json_type_parameter),
  }
}

///|
fn json_trait_method(method : @mbti_ast.TraitMethodSig) -> Json {
  {
    "name": @json.to_json(method.name),
    "params": json_list(method.params, json_parameter),
    "has_default": method.has_default,
    "return_": json_return(method.return_),
    "type_params": json_list(method.type_params, json_type_parameter),
  }
}

///|
fn json_signature(sig : @mbti_ast.Sig) -> Json {
  match sig {
    Func(signature) => { "$tag": "Func", "0": json_func_sig(signature) }
    Type(signature) => {
      let data : Json = {
        "name": @json.to_json(signature.name),
        "type_params": json_list(
          signature.type_params,
          json_simple_type_parameter,
        ),
        "components": json_type_definition(signature.components),
        "vis": json_visibility(signature.vis),
      }
      { "$tag": "Type", "0": data }
    }
    Trait(signature) => {
      let data : Json = {
        "name": @json.to_json(signature.name),
        "super_traits": json_list(signature.super_traits, json_qualified_name),
        "methods": json_list(signature.methods, json_trait_method),
        "vis": json_visibility(signature.vis),
      }
      { "$tag": "Trait", "0": data }
    }
    Alias(signature) => { "$tag": "Alias", "0": json_alias(signature) }
    Impl(signature) => {
      let data : Json = {
        "type_params": json_list(signature.type_params, json_type_parameter),
        "type_": json_type(signature.type_),
        "trait_name": json_qualified_name(signature.trait_name),
      }
      { "$tag": "Impl", "0": data }
    }
    Const(signature) => {
      let expr = @syntax.Expr::Constant(
        c=signature.value,
        loc=signature.name.loc,
      )
      let value = match expr.json_repr() {
        Object(fields) => fields.get("c").unwrap_or(Json::null())
        _ => Json::null()
      }
      let data : Json = {
        "name": @json.to_json(signature.name),
        "type_": json_type(signature.type_),
        "value": value,
      }
      { "$tag": "Const", "0": data }
    }
    Value(signature) => {
      let data : Json = {
        "name": @json.to_json(signature.name),
        "type_": json_type(signature.type_),
      }
      { "$tag": "Value", "0": data }
    }
  }
}

///|
fn json_alias(signature : @mbti_ast.AliasSig) -> Json {
  match signature {
    TypeAlias(name~, type_params~, type_~, vis~, ..) =>
      {
        "type": "AliasSig::TypeAlias",
        "name": @json.to_json(name),
        "type_params": json_list(type_params, json_simple_type_parameter),
        "type_": json_type(type_),
        "vis": json_visibility(vis),
      }
    FuncAlias(name~, type_name~, ..) =>
      {
        "type": "AliasSig::FnAlias",
        "name": @json.to_json(name),
        "type_name": @json.to_json(type_name),
      }
    Using(pkg~, target~, name~, kind~, ..) => {
      let kind = match kind {
        Value => "value"
        Type => "type"
        Trait => "trait"
      }
      {
        "type": "AliasSig::Using",
        "pkg": @json.to_json(pkg),
        "target": @json.to_json(target),
        "name": @json.to_json(name),
        "kind": kind,
      }
    }
  }
}

///|
fn json_mbti(mbti : @mbti_ast.Mbti) -> Json {
  let imports = json_list(mbti.imports, package_import => {
    "name": package_import.name,
    "alias_": @json.to_json(package_import.alias_),
  })
  let signatures = json_list(mbti.sigs, item => {
    let (sig, loc) = item
    Json::array([json_signature(sig), json_location(loc)])
  })
  { "package_name": mbti.package_name, "imports": imports, "sigs": signatures }
}
