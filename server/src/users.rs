//! The users of the instance: the admin's list, and making, resetting and deleting them, and the
//! roles they carry. Only an admin reaches these routes. Several users can be Admin, each with
//! every admin power; "is admin" means the role is the Admin role and nothing else. The first
//! account is always the Admin: no other admin may change its role, reset it or delete it.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::auth::{self, Session};
use crate::error::{AppError, AppResult};
use crate::time::now;

const USERNAME_MAX: usize = 32;
const ROLE_NAME_MAX: usize = 32;
/// The two built-in roles, by the ids the migration gives them.
const ADMIN_ROLE: i64 = 1;
const USER_ROLE: i64 = 2;

#[derive(Serialize, utoipa::ToSchema)]
pub struct UserRow {
    id: i64,
    username: String,
    role_id: i64,
    is_admin: bool,
    must_change_password: bool,
    created_at: i64,
}

/// A new user or a reset one: the one-time password is answered once, here, and never again.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Issued {
    id: i64,
    username: String,
    one_time_password: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewUserName {
    username: String,
    /// The role to make the user with; the User role when none is given.
    role_id: Option<i64>,
}

pub(crate) fn checked_username(name: &str) -> AppResult<String> {
    let name = name.trim();
    let ok = !name.is_empty()
        && name.chars().count() <= USERNAME_MAX
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    if !ok {
        return Err(AppError::bad(format!(
            "Username must be 1 to {USERNAME_MAX} letters, digits, '.', '_' or '-'"
        )));
    }
    Ok(name.to_owned())
}

/// Maps a write's unique violation to the one plain refusal a taken name gets. The unique index
/// is NOCASE: any case of a taken name is taken.
pub(crate) fn name_taken(e: sqlx::Error) -> AppError {
    match &e {
        sqlx::Error::Database(d) if d.is_unique_violation() => {
            AppError::bad("That username is taken")
        }
        _ => AppError::from(e),
    }
}

/// An admin may change an account that is not their own and not the first: nobody may change,
/// reset or delete their own account through these routes, and the first account is untouchable.
fn check_target(session: &Session, id: i64) -> AppResult<()> {
    session.require_admin()?;
    if id == session.user_id {
        return Err(AppError::bad("Use Change password for your own account"));
    }
    if id == 1 {
        return Err(AppError::Forbidden("The first account cannot be changed"));
    }
    Ok(())
}

/// Whether a role id names a role; a write that names an unknown one is the caller's mistake.
async fn known_role(state: &AppState, role_id: i64) -> AppResult<()> {
    sqlx::query_scalar!("SELECT id FROM roles WHERE id = ?", role_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::bad("Unknown role"))?;
    Ok(())
}

/// Every user, by id.
#[utoipa::path(get, path = "/api/users", responses((status = OK, body = [UserRow])))]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<UserRow>>> {
    session.require_admin()?;
    let rows = sqlx::query_as!(
        UserRow,
        r#"SELECT id AS "id!", username, role_id,
                  role_id = 1 AS "is_admin: bool",
                  must_change AS "must_change_password: bool", created_at
           FROM users ORDER BY id"#
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// Creates a user with a one-time password; the only time that password is ever answered.
#[utoipa::path(post, path = "/api/users", request_body = NewUserName, responses((status = OK, body = Issued)))]
pub async fn create(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<NewUserName>,
) -> AppResult<Json<Issued>> {
    session.require_admin()?;
    let username = checked_username(&body.username)?;
    let role_id = body.role_id.unwrap_or(USER_ROLE);
    known_role(&state, role_id).await?;
    let password = auth::one_time_password();
    let hash = state.auth.hash(password.clone()).await?;
    let at = now();
    let id = sqlx::query_scalar!(
        r#"INSERT INTO users (username, password_hash, must_change, role_id, created_at)
           VALUES (?, ?, 1, ?, ?) RETURNING id AS "id!""#,
        username,
        hash,
        role_id,
        at
    )
    .fetch_one(&state.db)
    .await
    .map_err(name_taken)?;
    Ok(Json(Issued {
        id,
        username,
        one_time_password: password,
    }))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UserRole {
    role_id: i64,
}

/// Moves a user to another role. Their session is untouched: the role is read from the
/// database on every request, so the change answers from their next one on.
#[utoipa::path(put, path = "/api/users/{id}/role", params(("id" = i64, Path)), request_body = UserRole, responses((status = NO_CONTENT)))]
pub async fn set_role(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<UserRole>,
) -> AppResult<StatusCode> {
    check_target(&session, id)?;
    known_role(&state, body.role_id).await?;
    let done = sqlx::query!(
        "UPDATE users SET role_id = ? WHERE id = ?",
        body.role_id,
        id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UserName {
    username: String,
}

/// Renames a user: only the sign-in name changes; their sessions, decks, password, two factor and
/// passkeys stay. The same targets as a role change: not your own account, not the first account.
#[utoipa::path(put, path = "/api/users/{id}/name", params(("id" = i64, Path)), request_body = UserName, responses((status = NO_CONTENT)))]
pub async fn set_name(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<UserName>,
) -> AppResult<StatusCode> {
    check_target(&session, id)?;
    let username = checked_username(&body.username)?;
    let done = sqlx::query!("UPDATE users SET username = ? WHERE id = ?", username, id)
        .execute(&state.db)
        .await
        .map_err(name_taken)?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// A user's new one-time password; their sessions end.
#[utoipa::path(post, path = "/api/users/{id}/reset", params(("id" = i64, Path)), responses((status = OK, body = Issued)))]
pub async fn reset(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Issued>> {
    check_target(&session, id)?;
    let username = sqlx::query_scalar!("SELECT username FROM users WHERE id = ?", id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let password = auth::one_time_password();
    let hash = state.auth.hash(password.clone()).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let done = sqlx::query!(
        "UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?",
        hash,
        id
    )
    .execute(&mut *tx)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    auth::end_sessions(&mut tx, id).await?;
    sqlx::query!("DELETE FROM passkeys WHERE user_id = ?", id)
        .execute(&mut *tx)
        .await?;
    sqlx::query!(
        "UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?",
        id
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Issued {
        id,
        username,
        one_time_password: password,
    }))
}

/// Deletes a user with everything of theirs: their sessions, prints and decks
/// (and so everything under them).
#[utoipa::path(delete, path = "/api/users/{id}", params(("id" = i64, Path)), responses((status = NO_CONTENT)))]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    check_target(&session, id)?;
    let mut tx = crate::db::begin(&state.db).await?;
    auth::end_sessions(&mut tx, id).await?;
    // The deck's cards, misses, builds and chats go with them by their foreign keys.
    sqlx::query!("DELETE FROM prints WHERE user_id = ?", id)
        .execute(&mut *tx)
        .await?;
    sqlx::query!("DELETE FROM decks WHERE user_id = ?", id)
        .execute(&mut *tx)
        .await?;
    let done = sqlx::query!("DELETE FROM users WHERE id = ?", id)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct RoleRow {
    id: i64,
    name: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewRoleName {
    name: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RoleChange {
    name: String,
}

fn checked_role_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > ROLE_NAME_MAX {
        return Err(AppError::bad(format!(
            "Role name must be 1 to {ROLE_NAME_MAX} characters"
        )));
    }
    Ok(name.to_owned())
}

fn role_taken(e: sqlx::Error) -> AppError {
    match &e {
        // The unique index is NOCASE: any case of a taken name is taken.
        sqlx::Error::Database(d) if d.is_unique_violation() => {
            AppError::bad("That role name is taken")
        }
        _ => AppError::from(e),
    }
}

async fn role_of(db: &sqlx::SqlitePool, id: i64) -> AppResult<RoleRow> {
    sqlx::query_as!(
        RoleRow,
        r#"SELECT id AS "id!", name FROM roles WHERE id = ?"#,
        id
    )
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)
}

/// Every role, by id: the two built-in ones first.
#[utoipa::path(get, path = "/api/roles", responses((status = OK, body = [RoleRow])))]
pub async fn list_roles(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<RoleRow>>> {
    session.require_admin()?;
    let rows = sqlx::query_as!(
        RoleRow,
        r#"SELECT id AS "id!", name FROM roles ORDER BY id"#
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// Adds a role of the admin's own.
#[utoipa::path(post, path = "/api/roles", request_body = NewRoleName, responses((status = OK, body = RoleRow)))]
pub async fn create_role(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<NewRoleName>,
) -> AppResult<Json<RoleRow>> {
    session.require_admin()?;
    let name = checked_role_name(&body.name)?;
    let id = sqlx::query_scalar!(
        r#"INSERT INTO roles (name) VALUES (?) RETURNING id AS "id!""#,
        name
    )
    .fetch_one(&state.db)
    .await
    .map_err(role_taken)?;
    Ok(Json(RoleRow { id, name }))
}

/// Renames a custom role. The Admin role keeps its name, and the User role its own.
#[utoipa::path(put, path = "/api/roles/{id}", params(("id" = i64, Path)), request_body = RoleChange, responses((status = OK, body = RoleRow)))]
pub async fn update_role(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<RoleChange>,
) -> AppResult<Json<RoleRow>> {
    session.require_admin()?;
    let role = role_of(&state.db, id).await?;
    let name = checked_role_name(&body.name)?;
    if role.id == ADMIN_ROLE {
        return Err(AppError::Forbidden("The Admin role cannot be changed"));
    }
    if role.id == USER_ROLE && name != role.name {
        // Any spelling other than the exact name is a rename: "user" and "USER" count.
        return Err(AppError::Forbidden("The User role cannot be renamed"));
    }
    sqlx::query!("UPDATE roles SET name = ? WHERE id = ?", name, id)
        .execute(&state.db)
        .await
        .map_err(role_taken)?;
    Ok(Json(role_of(&state.db, id).await?))
}

/// Deletes a custom role; its users move to User.
#[utoipa::path(delete, path = "/api/roles/{id}", params(("id" = i64, Path)), responses((status = NO_CONTENT)))]
pub async fn remove_role(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    session.require_admin()?;
    let role = role_of(&state.db, id).await?;
    if role.id == ADMIN_ROLE {
        return Err(AppError::Forbidden("The Admin role cannot be deleted"));
    }
    if role.id == USER_ROLE {
        return Err(AppError::Forbidden("The User role cannot be deleted"));
    }
    let mut tx = crate::db::begin(&state.db).await?;
    // The move happens here because users.role_id carries no foreign key.
    sqlx::query!(
        "UPDATE users SET role_id = ? WHERE role_id = ?",
        USER_ROLE,
        id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!("DELETE FROM roles WHERE id = ?", id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::{checked_role_name, checked_username};

    #[test]
    fn usernames_are_short_plain_words() {
        assert_eq!(checked_username("  Dana_1.x- ").unwrap(), "Dana_1.x-");
        assert!(checked_username("").is_err());
        assert!(checked_username("   ").is_err());
        assert!(checked_username("a b").is_err());
        assert!(checked_username("d\u{e4}na").is_err());
        assert!(checked_username(&"x".repeat(32)).is_ok());
        assert!(checked_username(&"x".repeat(33)).is_err());
    }

    #[test]
    fn role_names_are_short_trimmed_words() {
        assert_eq!(checked_role_name("  Friend ").unwrap(), "Friend");
        assert!(checked_role_name("").is_err());
        assert!(checked_role_name("   ").is_err());
        assert!(checked_role_name(&"x".repeat(32)).is_ok());
        assert!(checked_role_name(&"x".repeat(33)).is_err());
    }
}
