//! Players: the instance's users by name, to seat at a game. Guests are not kept: one lives only in
//! the game they sit in.

use axum::Json;
use axum::extract::State;
use serde::Serialize;

use crate::AppState;
use crate::error::AppResult;

#[derive(Serialize, utoipa::ToSchema)]
pub struct UserBrief {
    id: i64,
    username: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Players {
    users: Vec<UserBrief>,
}

/// Every user by name, in the order they joined. Any signed-in user reads it.
#[utoipa::path(get, path = "/api/players", responses((status = OK, body = Players)))]
pub async fn list(State(state): State<AppState>) -> AppResult<Json<Players>> {
    let users = sqlx::query_as!(
        UserBrief,
        "SELECT id AS \"id!\", username FROM users ORDER BY id"
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(Players { users }))
}
